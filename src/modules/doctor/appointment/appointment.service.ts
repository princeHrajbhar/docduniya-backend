import crypto from 'node:crypto';
import type { FilterQuery } from 'mongoose';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { PatientProfile, type IPatientProfile } from '../../Patient/patient-profile/patientProfile.model.js';
import { DoctorProfile, type IDoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { Organization } from '../doctor-organization/organization.model.js';
import { DEFAULTS, DoctorAvailability } from '../doctor-availability/doctorAvailability.model.js';
import {
  addDays,
  findAvailableSlots,
  findBookableSlot,
  localDate,
  occupyingFilter,
  type Slot,
} from '../doctor-availability/doctorAvailability.slots.js';
import { Appointment, LIMITS, type IAppointment, type Reminder } from './appointment.model.js';
import { pushReminders, reminderEntry, visitReminders } from './appointment.reminders.js';
import { nextCounterValue } from './appointmentCounter.model.js';
import {
  BOOKING_RULES,
  CANCEL_CATEGORIES_BY_ROLE,
  DEFAULT_CANCEL_CATEGORY,
  ONLINE_MODES,
  TRANSITIONS,
  type Actor,
  type Perspective,
  type TransitionName,
} from './appointment.types.js';
import type {
  AdminBookingInput,
  AppointmentListQuery,
  BookingInput,
  CancelInput,
  CompleteInput,
  ConfirmInput,
  DoctorSearchQuery,
  NotesInput,
  RescheduleInput,
} from './appointment.validation.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const APPOINTMENT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no 0/O/1/I

/** Hidden fields each side may read. */
const SELECT_BY_PERSPECTIVE: Record<Perspective, string> = {
  patient: '',
  doctor: '+doctorNotes +teleconsultation.hostUrl +teleconsultation.passcode',
  organization: '+internalNotes',
  admin: '+doctorNotes +internalNotes +teleconsultation.hostUrl +teleconsultation.passcode',
};

/** Notes each side may write. */
const NOTE_FIELDS_BY_PERSPECTIVE: Record<Perspective, readonly string[]> = {
  patient: [],
  doctor: ['patientInstructions', 'doctorNotes'],
  organization: ['patientInstructions', 'internalNotes'],
  admin: ['patientInstructions', 'doctorNotes', 'internalNotes'],
};

const ROLE_OF: Record<Perspective, string> = { patient: 'patient', doctor: 'doctor', organization: 'organization', admin: 'admin' };

/** Who is placing the booking: the patient themself, or an admin / front desk for them. */
export interface BookingContext {
  role: 'patient' | 'admin';
  actorUserId: string;
  bookingSource: 'patient_app' | 'admin' | 'front_desk' | 'phone' | 'walk_in';
}

const patientContext = (patientUserId: string): BookingContext => ({
  role: 'patient',
  actorUserId: patientUserId,
  bookingSource: 'patient_app',
});

export interface BookingResult {
  appointment: IAppointment;
  /** True when an earlier request with the same idempotency key already did this. */
  replayed: boolean;
}

export class AppointmentService {
  // =========================================================================
  // Search doctors (like browsing restaurants before ordering)
  // =========================================================================

  async searchDoctors(query: DoctorSearchQuery) {
    const from = query.date ?? localDate(DEFAULTS.timezone);
    const to = addDays(from, BOOKING_RULES.SEARCH_DAYS - 1);

    const organizations = await Organization.find({
      status: 'active',
      verificationStatus: 'verified',
      ...(query.organizationId ? { _id: query.organizationId } : {}),
      ...(query.city ? { 'address.city': new RegExp(`^${escapeRegExp(query.city)}$`, 'i') } : {}),
    })
      .select('name address.city')
      .lean();
    const organizationNames = new Map(organizations.map((o) => [String(o._id), { id: String(o._id), name: o.name, city: o.address?.city }]));

    const doctorIds = await DoctorAvailability.distinct('doctorId', {
      status: 'active',
      organizationId: { $in: organizations.map((o) => o._id) },
      ...(query.mode ? { $or: [{ consultationModes: query.mode }, { 'weeklyShifts.consultationModes': query.mode }] } : {}),
    });

    const filter: FilterQuery<IDoctorProfile> = { _id: { $in: doctorIds }, status: 'active', verificationStatus: 'verified' };
    if (query.specialization) {
      const specialization = new RegExp(escapeRegExp(query.specialization), 'i');
      filter.$or = [{ primarySpecialization: specialization }, { additionalSpecializations: specialization }];
    }
    const sort = { 'ratingSummary.averageRating': -1 as const, 'ratingSummary.totalReviews': -1 as const, _id: 1 as const };
    const fields = 'salutation firstName lastName primarySpecialization additionalSpecializations practiceStartYear languagesSpoken ratingSummary consultationFees';

    const withAvailability = async (doctor: IDoctorProfile) => {
      const slots = await findAvailableSlots({
        doctorId: String(doctor._id), from, to, organizationId: query.organizationId, mode: query.mode,
      });
      const visible = slots.filter((slot) => organizationNames.has(slot.organizationId));
      return { doctor, slots: visible };
    };

    let total: number;
    let rows: Array<{ doctor: IDoctorProfile; slots: Slot[] }>;
    if (query.availableOnly) {
      // Availability must be known before paging; the candidate list is capped to keep this bounded.
      const candidates = await DoctorProfile.find(filter).select(fields).sort(sort).limit(200).exec();
      const checked = (await Promise.all(candidates.map(withAvailability))).filter((row) => row.slots.length > 0);
      total = checked.length;
      rows = checked.slice((query.page - 1) * query.limit, query.page * query.limit);
    } else {
      const [doctors, count] = await Promise.all([
        DoctorProfile.find(filter).select(fields).sort(sort).skip((query.page - 1) * query.limit).limit(query.limit).exec(),
        DoctorProfile.countDocuments(filter),
      ]);
      total = count;
      rows = await Promise.all(doctors.map(withAvailability));
    }

    return { from, to, total, rows, organizations: organizationNames };
  }

  // =========================================================================
  // Booking: hold -> confirm (or both at once)
  // =========================================================================

  /** Step 1: reserve the slot for a few minutes while the patient finishes booking. */
  async hold(patientUserId: string, input: BookingInput, context: BookingContext = patientContext(patientUserId)): Promise<BookingResult> {
    const now = new Date();
    const byAdmin = context.role === 'admin';
    if (input.idempotencyKey) {
      const existing = await Appointment.findOne({ patientUserId, idempotencyKey: input.idempotencyKey });
      if (existing) return { appointment: assertSameRequest(existing, input), replayed: true };
    }

    const patient = await PatientProfile.findOne({ userId: patientUserId });
    if (!patient) throw new AppError('Create your patient profile before booking an appointment', 400, ErrorCode.BAD_REQUEST);
    if (patient.status !== 'active') {
      throw new AppError('Your patient profile is inactive; appointments cannot be booked', 403, ErrorCode.FORBIDDEN);
    }
    const doctor = await DoctorProfile.findById(input.doctorId);
    if (!doctor) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);

    const slot = await findBookableSlot(input.doctorId, input.start, {
      organizationId: input.organizationId,
      mode: input.consultationMode,
      now,
      ignoreMinNotice: byAdmin,
    });
    if (!slot) throw await slotUnavailable(doctor, input.start, { organizationId: input.organizationId, mode: input.consultationMode }, now);

    await assertPatientCanBook(patient, input.doctorId, slot, now, undefined, { skipLimits: byAdmin });
    if (input.parentAppointmentId) await assertOwnAppointment(input.parentAppointmentId, patientUserId);

    const organization = await Organization.findById(slot.organizationId).select('name type address location phone').lean();
    const fields = {
      patientId: patient._id,
      patientUserId,
      doctorId: doctor._id,
      doctorUserId: doctor.userId,
      patientSnapshot: patientSnapshotOf(patient, now),
      doctorSnapshot: doctorSnapshotOf(doctor),
      appointmentType: input.appointmentType ?? (input.parentAppointmentId ? 'follow_up' : 'new_consultation'),
      consultationMode: input.consultationMode,
      specialization: doctor.primarySpecialization,
      organizationId: slot.organizationId,
      ...(slot.practiceLocationId ? { practiceLocationId: slot.practiceLocationId } : {}),
      ...(organization ? { locationSnapshot: locationSnapshotOf(organization) } : {}),
      scheduledStart: slot.start,
      scheduledEnd: slot.end,
      timezone: slot.timezone,
      localDate: slot.date,
      scheduleId: slot.scheduleId,
      status: 'held',
      expiresAt: new Date(now.getTime() + BOOKING_RULES.HOLD_MINUTES * MINUTE_MS),
      ...intakeOf(input, now),
      ...(input.parentAppointmentId ? { parentAppointmentId: input.parentAppointmentId } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      statusHistory: [{ to: 'held', changedByRole: context.role, changedByUserId: context.actorUserId, changedAt: now }],
      bookingSource: context.bookingSource,
      bookedByRole: context.role,
      bookedByUserId: context.actorUserId,
      createdBy: context.actorUserId,
      updatedBy: context.actorUserId,
    };

    const result = await reserveSeat(fields, slot, now);
    if (result.replayed) return { appointment: assertSameRequest(result.appointment, input), replayed: true };

    // Final guard against a racing booking the unique indexes cannot see (overlapping times).
    const conflict = await findOverlap(result.appointment, now, 'older');
    if (conflict) {
      await Appointment.deleteOne({ _id: result.appointment._id });
      throw await slotUnavailable(doctor, input.start, { organizationId: input.organizationId, mode: input.consultationMode }, now);
    }

    logger.info({ appointmentId: result.appointment._id, doctorId: input.doctorId, start: slot.start }, 'Appointment slot held');
    return result;
  }

  /**
   * Step 2: confirm. The slot and the doctor are checked again right now; the appointment is
   * confirmed only if both are still available and the hold has not run out.
   */
  async confirm(appointment: IAppointment, input: ConfirmInput, actor: Actor, role: 'patient' | 'admin' = 'patient'): Promise<IAppointment> {
    if (appointment.status === 'confirmed') return appointment; // retried confirm
    const now = new Date();
    const lapsed = appointment.status === 'expired'
      || (appointment.status === 'held' && (!appointment.expiresAt || appointment.expiresAt <= now));
    if (lapsed) {
      await expireHolds({ _id: appointment._id }, now, 'Hold ran out before confirmation');
      const error = new AppError(
        `Your ${BOOKING_RULES.HOLD_MINUTES}-minute hold on this slot ran out. Please pick a slot again.`,
        410,
        ErrorCode.HOLD_EXPIRED,
      );
      error.details = { suggestedSlots: await suggestions(String(appointment.doctorId), appointment.scheduledStart, {
        organizationId: String(appointment.organizationId ?? ''), mode: appointment.consultationMode }, now) };
      throw error;
    }
    if (appointment.status !== 'held') {
      throw new AppError(`This booking is ${appointment.status} and cannot be confirmed`, 409, ErrorCode.BOOKING_CONFLICT);
    }

    const online = (ONLINE_MODES as readonly string[]).includes(appointment.consultationMode);
    if (online && !appointment.consents?.teleconsultationConsentAt && !input.teleconsultationConsent) {
      throw new AppError('Please accept the teleconsultation consent (teleconsultationConsent: true) for an online visit', 400, ErrorCode.VALIDATION_ERROR);
    }

    const slot = await findBookableSlot(String(appointment.doctorId), appointment.scheduledStart, {
      organizationId: appointment.organizationId ? String(appointment.organizationId) : undefined,
      mode: appointment.consultationMode,
      now,
      excludeAppointmentId: String(appointment._id),
      ignoreMinNotice: role === 'admin',
    });
    if (!slot) {
      await expireHolds({ _id: appointment._id }, now, 'Slot or doctor no longer available at confirmation');
      const doctor = await DoctorProfile.findById(appointment.doctorId);
      throw await slotUnavailable(doctor, appointment.scheduledStart, {
        organizationId: appointment.organizationId ? String(appointment.organizationId) : undefined,
        mode: appointment.consultationMode,
      }, now);
    }

    const tokenNumber = await nextCounterValue(`token:${appointment.doctorId}:${appointment.organizationId}:${appointment.localDate}`);
    const intake = intakeOf(input, now);
    const updated = await Appointment.findOneAndUpdate(
      { _id: appointment._id, status: 'held', expiresAt: { $gt: now } },
      {
        $set: {
          status: 'confirmed',
          confirmedAt: now,
          tokenNumber,
          scheduledEnd: slot.end,
          durationMinutes: Math.round((slot.end.getTime() - slot.start.getTime()) / MINUTE_MS),
          ...flattenIntake(intake),
          reminders: visitReminders(slot.start, now),
          updatedBy: actor.userId,
        },
        $unset: { expiresAt: 1 },
        $push: historyEntry('held', 'confirmed', role, actor.userId, now),
        $inc: { __v: 1 },
      },
      { new: true },
    );
    if (updated) {
      logger.info({ appointmentId: updated._id, tokenNumber }, 'Appointment confirmed');
      return updated;
    }

    // Lost a race with the hold sweeper (or a parallel confirm).
    const latest = await Appointment.findById(appointment._id);
    if (latest?.status === 'confirmed') return latest;
    throw new AppError('Your hold on this slot ran out. Please pick a slot again.', 410, ErrorCode.HOLD_EXPIRED);
  }

  /** Hold + confirm in one call ("place order"). Nothing is left held if confirmation fails. */
  async book(patientUserId: string, input: BookingInput, context: BookingContext = patientContext(patientUserId)): Promise<BookingResult> {
    const { appointment, replayed } = await this.hold(patientUserId, input, context);
    if (appointment.status !== 'held') return { appointment, replayed };
    try {
      const actor = { userId: context.actorUserId, isAdmin: context.role === 'admin' };
      return { appointment: await this.confirm(appointment, input, actor, context.role), replayed };
    } catch (error) {
      await expireHolds({ _id: appointment._id, status: 'held' }, new Date(), 'Booking could not be confirmed');
      throw error;
    }
  }

  /**
   * Admin / front desk books for a patient (phone call, walk-in). Same slot and doctor checks
   * as a patient booking; the notice period and the patient's hold/upcoming limits do not apply.
   */
  async bookForPatient(input: AdminBookingInput, actor: Actor): Promise<BookingResult> {
    const { patientId, bookingSource, ...booking } = input;
    const patient = await PatientProfile.findById(patientId).select('userId').lean();
    if (!patient) throw new AppError('Patient not found', 404, ErrorCode.BAD_REQUEST);
    return this.book(String(patient.userId), booking, { role: 'admin', actorUserId: actor.userId, bookingSource });
  }

  /** The patient abandons checkout: the slot is freed immediately. */
  async releaseHold(appointment: IAppointment, actor: Actor): Promise<void> {
    if (appointment.status !== 'held') {
      throw new AppError(`This booking is ${appointment.status}; use cancel instead`, 409, ErrorCode.BOOKING_CONFLICT);
    }
    await expireHolds({ _id: appointment._id }, new Date(), 'Released by the patient');
    logger.info({ actorUserId: actor.userId, appointmentId: appointment._id }, 'Appointment hold released');
  }

  // =========================================================================
  // Lookups
  // =========================================================================

  /** One appointment, if the caller is on the matching side of it. Otherwise "not found". */
  async resolve(perspective: Perspective, actor: Actor, id: string): Promise<IAppointment> {
    const appointment = await Appointment.findById(id).select(SELECT_BY_PERSPECTIVE[perspective]);
    if (!appointment || !(await canSee(perspective, actor, appointment))) {
      throw new AppError('Appointment not found', 404, ErrorCode.BAD_REQUEST);
    }
    return appointment;
  }

  async list(perspective: Perspective, actor: Actor, query: AppointmentListQuery) {
    const now = new Date();
    const and: FilterQuery<IAppointment>[] = [];

    if (perspective === 'patient') and.push({ patientUserId: actor.userId });
    if (perspective === 'doctor') and.push({ doctorUserId: actor.userId });
    if (perspective === 'organization') {
      const owned = (await Organization.find({ ownerUserId: actor.userId }).select('_id').lean()).map((o) => String(o._id));
      and.push({ organizationId: { $in: owned } });
    }
    // Doctors and clinics see real bookings, not checkouts in progress.
    if (query.status) and.push({ status: { $in: query.status } });
    else if (perspective === 'doctor' || perspective === 'organization') and.push({ status: { $nin: ['held', 'expired'] } });

    if (query.when === 'upcoming') and.push({ scheduledStart: { $gte: now } });
    if (query.when === 'past') and.push({ scheduledStart: { $lt: now } });
    if (query.date) and.push({ localDate: query.date });
    if (query.from) and.push({ scheduledStart: { $gte: query.from } });
    if (query.to) and.push({ scheduledStart: { $lte: query.to } });
    if (query.doctorId) and.push({ doctorId: query.doctorId });
    if (query.organizationId) and.push({ organizationId: query.organizationId });
    if (query.patientId && perspective !== 'patient') and.push({ patientId: query.patientId });
    if (query.needsAttention !== undefined) {
      and.push({ availabilityIssue: query.needsAttention ? { $exists: true } : { $exists: false } });
    }
    if (query.search && perspective !== 'patient') {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      and.push({ $or: [{ appointmentNumber: search }, { 'patientSnapshot.fullName': search }, { 'patientSnapshot.phone': search }] });
    }

    const filter = and.length ? { $and: and } : {};
    const direction = query.when === 'upcoming' ? 1 : -1;
    const [appointments, total] = await Promise.all([
      Appointment.find(filter)
        .sort({ scheduledStart: direction, _id: direction })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      Appointment.countDocuments(filter),
    ]);
    return { appointments, total };
  }

  // =========================================================================
  // Changes after booking
  // =========================================================================

  async cancel(appointment: IAppointment, perspective: Perspective, actor: Actor, input: CancelInput): Promise<IAppointment> {
    const now = new Date();
    if (appointment.status === 'held') {
      await this.releaseHold(appointment, actor);
      return (await Appointment.findById(appointment._id))!;
    }
    const cancellable = perspective === 'patient' ? ['confirmed'] : ['confirmed', 'checked_in'];
    if (!cancellable.includes(appointment.status)) {
      throw new AppError(`An appointment that is ${appointment.status} cannot be cancelled`, 409, ErrorCode.BOOKING_CONFLICT);
    }
    if (perspective === 'patient' && appointment.scheduledStart <= now) {
      throw new AppError('This appointment has already started; please contact the clinic', 400, ErrorCode.BAD_REQUEST);
    }
    const category = input.category ?? DEFAULT_CANCEL_CATEGORY[perspective];
    if (!CANCEL_CATEGORIES_BY_ROLE[perspective].includes(category)) {
      throw new AppError(`Cancellation reason "${category}" is not allowed here`, 400, ErrorCode.VALIDATION_ERROR);
    }
    const isLate = perspective === 'patient'
      && appointment.scheduledStart.getTime() - now.getTime() < BOOKING_RULES.LATE_CANCELLATION_HOURS * HOUR_MS;

    const updated = await conditionalUpdate(appointment, {
      $set: {
        status: 'cancelled',
        cancellation: {
          cancelledByRole: ROLE_OF[perspective],
          cancelledByUserId: actor.userId,
          category,
          ...(input.reason ? { reason: input.reason } : {}),
          cancelledAt: now,
          ...(isLate ? { isLateCancellation: true } : {}),
        },
        updatedBy: actor.userId,
      },
      $push: {
        ...historyEntry(appointment.status, 'cancelled', ROLE_OF[perspective], actor.userId, now, input.reason),
        ...pushReminders(reminderEntry('cancellation_notice', now)),
      },
    });
    logger.info({ actorUserId: actor.userId, appointmentId: appointment._id, perspective, category }, 'Appointment cancelled');
    return updated;
  }

  /**
   * Moves a confirmed appointment to another free slot of the same doctor. The new seat is
   * claimed and the old one released in a single atomic update, so the patient never ends
   * up with no slot (or two).
   */
  async reschedule(appointment: IAppointment, perspective: Perspective, actor: Actor, input: RescheduleInput): Promise<IAppointment> {
    const now = new Date();
    if (appointment.status !== 'confirmed') {
      throw new AppError(`An appointment that is ${appointment.status} cannot be rescheduled`, 409, ErrorCode.BOOKING_CONFLICT);
    }
    if (perspective === 'patient' && appointment.scheduledStart <= now) {
      throw new AppError('This appointment has already started; please contact the clinic', 400, ErrorCode.BAD_REQUEST);
    }
    if (perspective !== 'admin' && appointment.rescheduleCount >= BOOKING_RULES.MAX_RESCHEDULES) {
      throw new AppError(`An appointment can be rescheduled at most ${BOOKING_RULES.MAX_RESCHEDULES} times; cancel and book again`, 429, ErrorCode.BOOKING_LIMIT);
    }
    if (input.start.getTime() === appointment.scheduledStart.getTime()) {
      throw new AppError('The appointment is already at this time', 400, ErrorCode.BAD_REQUEST);
    }

    const doctorId = String(appointment.doctorId);
    const options = {
      organizationId: appointment.organizationId ? String(appointment.organizationId) : undefined,
      mode: appointment.consultationMode,
    };
    const slot = await findBookableSlot(doctorId, input.start, { ...options, now, excludeAppointmentId: String(appointment._id) });
    if (!slot) throw await slotUnavailable(await DoctorProfile.findById(doctorId), input.start, options, now);

    const patient = await PatientProfile.findById(appointment.patientId);
    if (patient) await assertPatientCanBook(patient, doctorId, slot, now, String(appointment._id));

    await expireHolds({ doctorId: appointment.doctorId, scheduledStart: slot.start, status: 'held', expiresAt: { $lte: now } }, now, 'Hold ran out');
    const tokenNumber = await nextCounterValue(`token:${doctorId}:${slot.organizationId}:${slot.date}`);
    const role = ROLE_OF[perspective];

    for (let seat = 1; seat <= slot.capacity; seat += 1) {
      let moved: IAppointment | null;
      try {
        moved = await Appointment.findOneAndUpdate(
          { _id: appointment._id, status: 'confirmed', __v: versionOf(appointment) },
          {
            $set: {
              scheduledStart: slot.start,
              scheduledEnd: slot.end,
              durationMinutes: Math.round((slot.end.getTime() - slot.start.getTime()) / MINUTE_MS),
              localDate: slot.date,
              timezone: slot.timezone,
              scheduleId: slot.scheduleId,
              slotSequence: seat,
              tokenNumber,
              // Keep what was already sent; replace what was still waiting for the old time.
              reminders: [
                ...appointment.toObject().reminders.filter((r: Reminder) => r.status !== 'scheduled'),
                ...visitReminders(slot.start, now, 'reschedule_notice'),
              ].slice(-LIMITS.reminders),
              updatedBy: actor.userId,
            },
            $unset: { availabilityIssue: 1 },
            $inc: { rescheduleCount: 1, __v: 1 },
            $push: {
              rescheduleHistory: {
                $each: [{
                  fromStart: appointment.scheduledStart, fromEnd: appointment.scheduledEnd, toStart: slot.start, toEnd: slot.end,
                  rescheduledByRole: role, rescheduledByUserId: actor.userId, reason: input.reason, rescheduledAt: now,
                }],
                $slice: -LIMITS.rescheduleHistory,
              },
            },
          },
          { new: true },
        );
      } catch (error) {
        const keys = duplicateKeys(error);
        if (keys?.includes('slotSequence')) continue; // seat taken, try the next one
        if (keys?.includes('patientId')) {
          throw new AppError('You already have a booking with this doctor at that time', 409, ErrorCode.BOOKING_CONFLICT);
        }
        throw error;
      }
      if (!moved) throw changedElsewhere();

      // Something overlapping slipped in at the same moment: put the appointment back.
      if (await findOverlap(moved, now, 'any')) {
        await revertReschedule(moved, appointment);
        throw await slotUnavailable(await DoctorProfile.findById(doctorId), input.start, options, now);
      }
      logger.info({ actorUserId: actor.userId, appointmentId: moved._id, to: slot.start }, 'Appointment rescheduled');
      return moved;
    }
    throw await slotUnavailable(await DoctorProfile.findById(doctorId), input.start, options, now);
  }

  /** check-in / start / complete / no-show, each only by the right side and at the right time. */
  async transition(
    appointment: IAppointment,
    name: TransitionName,
    perspective: Perspective,
    actor: Actor,
    input: CompleteInput = {},
  ): Promise<IAppointment> {
    const rule = TRANSITIONS[name];
    if (!(rule.by as readonly string[]).includes(perspective)) {
      throw new AppError(`You cannot ${name} this appointment`, 403, ErrorCode.FORBIDDEN);
    }
    if (!(rule.from as readonly string[]).includes(appointment.status)) {
      throw new AppError(`Cannot ${name} an appointment that is ${appointment.status}`, 409, ErrorCode.BOOKING_CONFLICT);
    }

    const now = new Date();
    const start = appointment.scheduledStart.getTime();
    const set: Record<string, unknown> = { status: rule.to, updatedBy: actor.userId };
    if (name === 'check-in' || name === 'start') {
      if (now.getTime() < start - BOOKING_RULES.CHECK_IN_EARLY_MINUTES * MINUTE_MS) {
        throw new AppError(`This can be done at most ${BOOKING_RULES.CHECK_IN_EARLY_MINUTES} minutes before the appointment`, 400, ErrorCode.BAD_REQUEST);
      }
    }
    if (name === 'check-in') set.checkedInAt = now;
    if (name === 'start') {
      set.consultationStartedAt = now;
      if (appointment.consultationMode === 'in_person' && !appointment.checkedInAt) set.checkedInAt = now;
    }
    if (name === 'complete') {
      set.completedAt = now;
      set.consultationEndedAt = now;
      if (input.followUp) set.followUp = input.followUp;
    }
    if (name === 'no-show') {
      if (now.getTime() < start + BOOKING_RULES.NO_SHOW_GRACE_MINUTES * MINUTE_MS) {
        throw new AppError(`A no-show can be marked ${BOOKING_RULES.NO_SHOW_GRACE_MINUTES} minutes after the start time`, 400, ErrorCode.BAD_REQUEST);
      }
      set.noShowMarkedAt = now;
      set.noShowMarkedBy = actor.userId;
    }

    // After the visit: ask for a review, and remind about a recommended follow-up a day before it.
    const notices: Array<ReturnType<typeof reminderEntry>> = [];
    if (name === 'complete') {
      notices.push(reminderEntry('review_request', new Date(now.getTime() + 2 * HOUR_MS)));
      if (input.followUp?.isRecommended && input.followUp.recommendedDate) {
        const dayBefore = new Date(input.followUp.recommendedDate.getTime() - 24 * HOUR_MS);
        notices.push(reminderEntry('follow_up_due', dayBefore > now ? dayBefore : now));
      }
    }

    const updated = await conditionalUpdate(appointment, {
      $set: set,
      $push: {
        ...historyEntry(appointment.status, rule.to, ROLE_OF[perspective], actor.userId, now),
        ...(notices.length ? pushReminders(...notices) : {}),
      },
    });
    logger.info({ actorUserId: actor.userId, appointmentId: appointment._id, to: rule.to }, 'Appointment status changed');
    return updated;
  }

  async updateNotes(appointment: IAppointment, perspective: Perspective, actor: Actor, input: NotesInput): Promise<IAppointment> {
    const allowed = NOTE_FIELDS_BY_PERSPECTIVE[perspective];
    const forbidden = Object.keys(input).filter((field) => !allowed.includes(field));
    if (forbidden.length) throw new AppError(`You cannot edit: ${forbidden.join(', ')}`, 403, ErrorCode.FORBIDDEN);

    const $set: Record<string, unknown> = { updatedBy: actor.userId };
    const $unset: Record<string, 1> = {};
    for (const [field, value] of Object.entries(input)) {
      if (value === null) $unset[field] = 1;
      else if (value !== undefined) $set[field] = value;
    }
    const updated = await conditionalUpdate(appointment, { $set, ...(Object.keys($unset).length ? { $unset } : {}) });
    return (await Appointment.findById(updated._id).select(SELECT_BY_PERSPECTIVE[perspective]))!;
  }
}

// ===========================================================================
// Booking engine
// ===========================================================================

/**
 * Claims a seat in the slot. The unique index {doctorId, scheduledStart, slotSequence}
 * (for appointments holding a slot) makes this atomic: when two patients race for the
 * same seat, exactly one insert succeeds and the other moves to the next seat.
 */
async function reserveSeat(fields: Record<string, unknown>, slot: Slot, now: Date): Promise<BookingResult> {
  await expireHolds({ doctorId: fields.doctorId, scheduledStart: slot.start, status: 'held', expiresAt: { $lte: now } }, now, 'Hold ran out');

  for (let seat = 1; seat <= slot.capacity; seat += 1) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const appointment = await Appointment.create({ ...fields, slotSequence: seat, appointmentNumber: generateAppointmentNumber() });
        return { appointment, replayed: false };
      } catch (error) {
        const keys = duplicateKeys(error);
        if (!keys) throw error;
        if (keys.includes('appointmentNumber')) continue; // random reference collided: retry
        if (keys.includes('slotSequence')) break; // seat taken: next seat
        if (keys.includes('idempotencyKey')) {
          const existing = await Appointment.findOne({ patientUserId: fields.patientUserId, idempotencyKey: fields.idempotencyKey });
          if (existing) return { appointment: existing, replayed: true };
        }
        if (keys.includes('patientId')) {
          throw new AppError('You already have a booking with this doctor at this time', 409, ErrorCode.BOOKING_CONFLICT);
        }
        throw error;
      }
    }
  }
  const error = new AppError('This slot was just fully booked. Please pick another time.', 409, ErrorCode.SLOT_UNAVAILABLE);
  error.details = {
    suggestedSlots: await suggestions(String(fields.doctorId), slot.start, { organizationId: slot.organizationId, mode: String(fields.consultationMode) }, now),
  };
  throw error;
}

/**
 * Overlaps the unique indexes cannot catch: the same doctor booked at an overlapping but
 * different time (or at another organization), or the same patient double-booked with
 * another doctor. `older`: only earlier bookings win (used right after inserting, so of two
 * racing bookings exactly one survives). `any`: any overlap counts (used when rescheduling).
 */
async function findOverlap(appointment: IAppointment, now: Date, mode: 'older' | 'any') {
  const start = appointment.scheduledStart;
  const end = appointment.scheduledEnd;
  return Appointment.findOne({
    _id: mode === 'older' ? { $lt: appointment._id } : { $ne: appointment._id },
    scheduledStart: { $lt: end },
    scheduledEnd: { $gt: start },
    $and: [
      occupyingFilter(now),
      {
        $or: [
          { doctorId: appointment.doctorId, scheduledStart: { $ne: start } },
          { doctorId: appointment.doctorId, organizationId: { $ne: appointment.organizationId } },
          { patientId: appointment.patientId },
        ],
      },
    ],
  })
    .select('_id')
    .lean();
}

/** Puts a rescheduled appointment back where it was (best effort, then cancel as last resort). */
async function revertReschedule(moved: IAppointment, original: IAppointment): Promise<void> {
  try {
    await Appointment.updateOne(
      { _id: moved._id, __v: versionOf(moved) },
      {
        $set: {
          scheduledStart: original.scheduledStart, scheduledEnd: original.scheduledEnd, durationMinutes: original.durationMinutes,
          localDate: original.localDate, timezone: original.timezone, scheduleId: original.scheduleId,
          slotSequence: original.slotSequence, tokenNumber: original.tokenNumber, reminders: original.reminders,
        },
        $inc: { rescheduleCount: -1, __v: 1 },
        $pop: { rescheduleHistory: 1 },
      },
    );
  } catch (error) {
    logger.error({ error, appointmentId: moved._id }, 'Reschedule could not be reverted; appointment left at the new time');
  }
}

/** Marks lapsed / released holds as expired so their seats are free again. */
async function expireHolds(filter: FilterQuery<IAppointment>, now: Date, reason: string): Promise<number> {
  const result = await Appointment.updateMany(
    { status: 'held', ...filter },
    {
      $set: { status: 'expired' },
      $push: { statusHistory: { $each: [{ from: 'held', to: 'expired', changedByRole: 'system', reason, changedAt: now }], $slice: -LIMITS.statusHistory } },
      $inc: { __v: 1 },
    },
  );
  return result.modifiedCount;
}

/** Background sweep: expires every hold whose time ran out. */
export async function expireLapsedHolds(now = new Date()): Promise<number> {
  return expireHolds({ expiresAt: { $lte: now } }, now, 'Hold ran out before confirmation');
}

/**
 * Applies a change only if nobody else changed the appointment since it was read
 * (version check). Prevents e.g. a cancel and a check-in racing each other.
 */
async function conditionalUpdate(appointment: IAppointment, update: Record<string, any>): Promise<IAppointment> {
  const updated = await Appointment.findOneAndUpdate(
    { _id: appointment._id, status: appointment.status, __v: versionOf(appointment) },
    { ...update, $inc: { ...(update.$inc ?? {}), __v: 1 } },
    { new: true },
  );
  if (!updated) throw changedElsewhere();
  return updated;
}

// ===========================================================================
// Rules
// ===========================================================================

/** Limits that stop double booking, hoarding and accidental duplicates for one patient. */
async function assertPatientCanBook(
  patient: IPatientProfile,
  doctorId: string,
  slot: Slot,
  now: Date,
  excludeId?: string,
  options: { skipLimits?: boolean } = {},
): Promise<void> {
  const occupying = occupyingFilter(now);
  const notSelf = excludeId ? { _id: { $ne: excludeId } } : {};

  const overlapping = await Appointment.exists({
    ...notSelf, ...occupying, patientId: patient._id, scheduledStart: { $lt: slot.end }, scheduledEnd: { $gt: slot.start },
  });
  if (overlapping) {
    throw new AppError('You already have an appointment at this time', 409, ErrorCode.BOOKING_CONFLICT);
  }
  const sameDay = await Appointment.exists({ ...notSelf, ...occupying, patientId: patient._id, doctorId, localDate: slot.date });
  if (sameDay) {
    throw new AppError('You already have an appointment with this doctor on that day. Reschedule it instead.', 409, ErrorCode.BOOKING_CONFLICT);
  }
  if (excludeId || options.skipLimits) return; // rescheduling adds no booking; the front desk is not limited

  const [holds, upcoming] = await Promise.all([
    Appointment.countDocuments({ patientId: patient._id, status: 'held', expiresAt: { $gt: now } }),
    Appointment.countDocuments({ patientId: patient._id, status: { $in: ['confirmed', 'checked_in'] }, scheduledStart: { $gt: now } }),
  ]);
  if (holds >= BOOKING_RULES.MAX_ACTIVE_HOLDS) {
    throw new AppError('You have too many bookings in progress. Finish or release one first.', 429, ErrorCode.BOOKING_LIMIT);
  }
  if (upcoming >= BOOKING_RULES.MAX_UPCOMING) {
    throw new AppError(`You can have at most ${BOOKING_RULES.MAX_UPCOMING} upcoming appointments`, 429, ErrorCode.BOOKING_LIMIT);
  }
}

/** A retried request must be the same booking; a reused key for something else is a client bug. */
function assertSameRequest(existing: IAppointment, input: BookingInput): IAppointment {
  const differentDoctor = String(existing.doctorId) !== input.doctorId;
  const differentTime = existing.rescheduleCount === 0 && existing.scheduledStart.getTime() !== input.start.getTime();
  if (differentDoctor || differentTime) {
    throw new AppError('This idempotency key was already used for a different booking', 409, ErrorCode.BOOKING_CONFLICT);
  }
  return existing;
}

async function assertOwnAppointment(id: string, patientUserId: string): Promise<void> {
  if (!(await Appointment.exists({ _id: id, patientUserId }))) {
    throw new AppError('parentAppointmentId is not one of your appointments', 400, ErrorCode.BAD_REQUEST);
  }
}

async function canSee(perspective: Perspective, actor: Actor, appointment: IAppointment): Promise<boolean> {
  if (perspective === 'admin') return actor.isAdmin;
  if (perspective === 'patient') return String(appointment.patientUserId) === actor.userId;
  if (perspective === 'doctor') return String(appointment.doctorUserId) === actor.userId;
  return Boolean(appointment.organizationId && (await Organization.exists({ _id: appointment.organizationId, ownerUserId: actor.userId })));
}

/** 409 with the reason and the next free slots, so the patient can pick again right away. */
async function slotUnavailable(
  doctor: IDoctorProfile | null,
  requested: Date,
  options: { organizationId?: string; mode?: string },
  now: Date,
): Promise<AppError> {
  if (!doctor || doctor.status !== 'active' || doctor.verificationStatus !== 'verified') {
    return new AppError('This doctor is not taking bookings right now', 409, ErrorCode.SLOT_UNAVAILABLE);
  }
  const error = new AppError(
    'This time is not available any more (already booked, outside the doctor\'s hours, or too soon / too far ahead). Please pick another slot.',
    409,
    ErrorCode.SLOT_UNAVAILABLE,
  );
  error.details = { suggestedSlots: await suggestions(String(doctor._id), requested, options, now) };
  return error;
}

async function suggestions(doctorId: string, around: Date, options: { organizationId?: string; mode?: string }, now: Date) {
  const from = localDate(DEFAULTS.timezone, around < now ? now : around);
  const slots = await findAvailableSlots({
    doctorId,
    from,
    to: addDays(from, BOOKING_RULES.SUGGESTION_DAYS - 1),
    organizationId: options.organizationId || undefined,
    mode: options.mode,
    now,
  });
  return slots.slice(0, BOOKING_RULES.SUGGESTIONS).map((slot) => ({
    start: slot.start.toISOString(),
    end: slot.end.toISOString(),
    date: slot.date,
    startTime: slot.startTime,
    timezone: slot.timezone,
    organizationId: slot.organizationId,
  }));
}

/** The document version used for optimistic concurrency. */
function versionOf(appointment: IAppointment): number {
  return appointment.get('__v') as number;
}

function changedElsewhere(): AppError {
  return new AppError('This appointment was changed by someone else. Reload it and try again.', 409, ErrorCode.BOOKING_CONFLICT);
}

// ===========================================================================
// Snapshots & helpers
// ===========================================================================

function patientSnapshotOf(patient: IPatientProfile, now: Date) {
  const dob = patient.dateOfBirth ? new Date(patient.dateOfBirth) : undefined;
  let age: number | undefined;
  if (dob) {
    age = now.getUTCFullYear() - dob.getUTCFullYear();
    const birthdayPassed = now.getUTCMonth() > dob.getUTCMonth()
      || (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() >= dob.getUTCDate());
    if (!birthdayPassed) age -= 1;
  }
  return {
    fullName: [patient.firstName, patient.middleName, patient.lastName].filter(Boolean).join(' '),
    gender: patient.gender,
    ...(dob ? { dateOfBirth: dob, ageYears: Math.max(age ?? 0, 0) } : {}),
    phone: patient.phone,
    ...(patient.email ? { email: patient.email } : {}),
  };
}

function doctorSnapshotOf(doctor: IDoctorProfile) {
  const registration = doctor.registrations.find((r) => r.isPrimary) ?? doctor.registrations[0];
  const qualifications = doctor.qualifications.map((q) => q.degree).filter(Boolean).join(', ');
  return {
    displayName: ['Dr.', doctor.firstName, doctor.lastName].filter(Boolean).join(' '),
    primarySpecialization: doctor.primarySpecialization,
    ...(qualifications ? { qualifications: qualifications.slice(0, 500) } : {}),
    ...(registration ? { registrationCouncil: registration.council, registrationNumber: registration.registrationNumber } : {}),
  };
}

function locationSnapshotOf(organization: Record<string, any>) {
  return {
    name: organization.name,
    type: organization.type,
    ...(organization.address ? { address: organization.address } : {}),
    ...(organization.location?.coordinates?.length ? { location: organization.location } : {}),
    ...(organization.phone ? { phone: organization.phone } : {}),
  };
}

/** Intake fields from a booking / confirm request, with consents turned into timestamps. */
function intakeOf(input: Partial<BookingInput & ConfirmInput>, now: Date) {
  return {
    ...(input.appointmentType ? { appointmentType: input.appointmentType } : {}),
    ...(input.reasonForVisit ? { reasonForVisit: input.reasonForVisit } : {}),
    ...(input.symptoms ? { symptoms: input.symptoms } : {}),
    ...(input.symptomsSince ? { symptomsSince: input.symptomsSince } : {}),
    ...(input.patientNotes ? { patientNotes: input.patientNotes } : {}),
    ...(input.teleconsultationConsent || input.recordsSharingConsent
      ? {
          consents: {
            ...(input.teleconsultationConsent ? { teleconsultationConsentAt: now } : {}),
            ...(input.recordsSharingConsent ? { recordsSharingConsentAt: now } : {}),
          },
        }
      : {}),
  };
}

/** `consents.x` paths so a confirm adds consents without wiping earlier ones. */
function flattenIntake(intake: ReturnType<typeof intakeOf>) {
  const { consents, ...rest } = intake as Record<string, any>;
  const flat: Record<string, unknown> = { ...rest };
  for (const [key, value] of Object.entries(consents ?? {})) flat[`consents.${key}`] = value;
  return flat;
}

function historyEntry(from: string, to: string, role: string, userId: string, now: Date, reason?: string) {
  return {
    statusHistory: {
      $each: [{ from, to, changedByRole: role, changedByUserId: userId, ...(reason ? { reason } : {}), changedAt: now }],
      $slice: -LIMITS.statusHistory,
    },
  };
}

function generateAppointmentNumber(): string {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (const byte of bytes) code += APPOINTMENT_CODE_ALPHABET[byte % APPOINTMENT_CODE_ALPHABET.length];
  return `AP${code}`;
}

function duplicateKeys(error: unknown): string[] | undefined {
  if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 11000) return undefined;
  return Object.keys((error as { keyPattern?: Record<string, unknown> }).keyPattern ?? {});
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
