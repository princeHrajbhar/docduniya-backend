import type { FilterQuery, Types } from 'mongoose';
import { logger } from '../../../config/Logger.js';
import { DoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { DoctorAvailability } from '../doctor-availability/doctorAvailability.model.js';
import { bookableOrganizationIds, coversInstant, type ScheduleLike } from '../doctor-availability/doctorAvailability.slots.js';
import { Appointment, LIMITS, type IAppointment } from './appointment.model.js';
import { pushReminders, reminderEntry } from './appointment.reminders.js';

/**
 * Keeps confirmed appointments honest after booking.
 *
 * A booking was valid when it was confirmed, but the doctor can later go on leave, the
 * schedule can change, or the doctor / organization can be suspended. Instead of silently
 * keeping a visit the doctor cannot attend, the appointment gets an `availabilityIssue` so
 * the patient (and clinic) see it and can reschedule or cancel. The flag clears itself
 * when the doctor becomes available again.
 */
export async function reconcileAvailabilityIssues(
  filter: { doctorId?: unknown; organizationId?: unknown },
): Promise<{ flagged: number; cleared: number }> {
  const now = new Date();
  const appointments = await Appointment.find({ ...filter, status: 'confirmed', scheduledStart: { $gt: now } })
    .select('doctorId organizationId scheduledStart availabilityIssue')
    .lean();
  if (!appointments.length) return { flagged: 0, cleared: 0 };

  const byDoctor = new Map<string, typeof appointments>();
  for (const appointment of appointments) {
    const key = String(appointment.doctorId);
    byDoctor.set(key, [...(byDoctor.get(key) ?? []), appointment]);
  }

  let flagged = 0;
  let cleared = 0;
  for (const [doctorId, list] of byDoctor) {
    const doctor = await DoctorProfile.findById(doctorId).select('userId status').lean();
    const schedules = (await DoctorAvailability.find({ doctorId, status: 'active' }).lean()) as unknown as Array<ScheduleLike & { organizationId: Types.ObjectId }>;
    const bookable = doctor
      ? await bookableOrganizationIds(doctorId, String(doctor.userId), list.map((a) => a.organizationId).filter(Boolean) as Types.ObjectId[])
      : new Set<string>();

    for (const appointment of list) {
      const organizationId = String(appointment.organizationId ?? '');
      let reason: string | null = null;
      if (!doctor || doctor.status !== 'active') reason = 'The doctor is not available';
      else if (!bookable.has(organizationId)) reason = 'The doctor is no longer available at this clinic / organization';
      else if (!schedules.some((s) => String(s.organizationId) === organizationId && coversInstant(s, appointment.scheduledStart))) {
        reason = 'The doctor is no longer available at this time (leave or schedule change)';
      }

      if (reason && appointment.availabilityIssue?.reason !== reason) {
        await Appointment.updateOne(
          { _id: appointment._id, status: 'confirmed' },
          {
            $set: { availabilityIssue: { reason, detectedAt: now } },
            // Tell the patient only the first time it is flagged.
            ...(appointment.availabilityIssue ? {} : { $push: pushReminders(reminderEntry('availability_notice', now)) }),
            $inc: { __v: 1 },
          },
        );
        flagged += 1;
      } else if (!reason && appointment.availabilityIssue) {
        await Appointment.updateOne({ _id: appointment._id, status: 'confirmed' }, { $unset: { availabilityIssue: 1 }, $inc: { __v: 1 } });
        cleared += 1;
      }
    }
  }
  if (flagged || cleared) logger.info({ ...filter, flagged, cleared }, 'Appointment availability reconciled');
  return { flagged, cleared };
}

/** Same as above, but never lets a failure break the caller (schedule / status changes). */
export async function safeReconcileAvailabilityIssues(filter: { doctorId?: unknown; organizationId?: unknown }): Promise<void> {
  await reconcileAvailabilityIssues(filter).catch((error) =>
    logger.error({ error, ...filter }, 'Could not re-check appointments after an availability change'),
  );
}

/**
 * Cancels every still-active, not-yet-started appointment matching `filter` (system action),
 * freeing their slots. Used when a patient or doctor profile is deleted.
 */
export async function cancelUpcomingAppointments(
  filter: FilterQuery<IAppointment>,
  category: 'patient_request' | 'doctor_unavailable',
  reason: string,
): Promise<number> {
  // Patients are told when the doctor side goes away; not when their own profile is deleted.
  const notify = category === 'doctor_unavailable';
  const now = new Date();
  const result = await Appointment.updateMany(
    { ...filter, status: { $in: ['held', 'confirmed'] } },
    {
      $set: { status: 'cancelled', cancellation: { cancelledByRole: 'system', category, reason, cancelledAt: now } },
      $unset: { expiresAt: 1 },
      $push: {
        statusHistory: {
          $each: [{ to: 'cancelled', changedByRole: 'system', reason, changedAt: now }],
          $slice: -LIMITS.statusHistory,
        },
        ...(notify ? pushReminders(reminderEntry('cancellation_notice', now)) : {}),
      },
      $inc: { __v: 1 },
    },
  );
  if (result.modifiedCount) logger.info({ count: result.modifiedCount, reason }, 'Upcoming appointments cancelled');
  return result.modifiedCount;
}
