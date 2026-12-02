import { getAssetUrl, type StoredAsset } from '../../file-manager/index.js';
import type { IDoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import type { Slot } from '../doctor-availability/doctorAvailability.slots.js';
import type { IAppointment } from './appointment.model.js';
import { BOOKING_RULES, TRANSITIONS, type Perspective } from './appointment.types.js';

const ASSET_URL_TTL_SECONDS = 900;

/** What the caller can do next, so the app shows the right buttons. */
function actionsFor(appointment: IAppointment, perspective: Perspective, now: Date) {
  const future = appointment.scheduledStart > now;
  const status = appointment.status;
  const transitions = Object.entries(TRANSITIONS)
    .filter(([, rule]) => (rule.by as readonly string[]).includes(perspective) && (rule.from as readonly string[]).includes(status))
    .map(([name]) => name);
  return {
    canConfirm: perspective === 'patient' && status === 'held' && Boolean(appointment.expiresAt && appointment.expiresAt > now),
    canCancel: status === 'held' || (status === 'confirmed' && (perspective !== 'patient' || future))
      || (status === 'checked_in' && perspective !== 'patient'),
    canReschedule: status === 'confirmed' && perspective !== 'doctor' && (perspective !== 'patient' || future)
      && (perspective === 'admin' || appointment.rescheduleCount < BOOKING_RULES.MAX_RESCHEDULES),
    statusActions: transitions,
  };
}

/** Full appointment for one side. Hidden notes only appear when that side selected them. */
export function toAppointmentResponse(appointment: IAppointment, perspective: Perspective) {
  const now = new Date();
  const plain = JSON.parse(JSON.stringify(appointment.toObject())) as Record<string, unknown>;
  delete plain.__v;
  if (perspective !== 'patient' && perspective !== 'admin') delete plain.idempotencyKey;
  if (perspective === 'patient') delete plain.reminders;

  return {
    ...plain,
    id: String(appointment._id),
    ...(appointment.status === 'held' && appointment.expiresAt
      ? { holdSecondsLeft: Math.max(Math.floor((appointment.expiresAt.getTime() - now.getTime()) / 1000), 0) }
      : {}),
    actions: actionsFor(appointment, perspective, now),
  };
}

/** Compact row for lists. */
export function toAppointmentSummary(appointment: IAppointment, perspective: Perspective) {
  return {
    id: String(appointment._id),
    appointmentNumber: appointment.appointmentNumber,
    status: appointment.status,
    scheduledStart: appointment.scheduledStart,
    scheduledEnd: appointment.scheduledEnd,
    localDate: appointment.localDate,
    timezone: appointment.timezone,
    tokenNumber: appointment.tokenNumber ?? null,
    consultationMode: appointment.consultationMode,
    appointmentType: appointment.appointmentType,
    doctor: { id: String(appointment.doctorId), ...appointment.toObject().doctorSnapshot },
    patient: {
      id: String(appointment.patientId),
      fullName: appointment.patientSnapshot?.fullName,
      ...(perspective !== 'patient' ? { phone: appointment.patientSnapshot?.phone, ageYears: appointment.patientSnapshot?.ageYears } : {}),
    },
    organization: appointment.organizationId
      ? { id: String(appointment.organizationId), name: appointment.locationSnapshot?.name, city: appointment.locationSnapshot?.address?.city }
      : null,
    availabilityIssue: appointment.availabilityIssue ?? null,
    expiresAt: appointment.status === 'held' ? appointment.expiresAt ?? null : null,
    reasonForVisit: appointment.reasonForVisit ?? null,
    createdAt: appointment.createdAt,
  };
}

const slotView = (slot: Slot) => ({
  start: slot.start.toISOString(),
  end: slot.end.toISOString(),
  date: slot.date,
  startTime: slot.startTime,
  timezone: slot.timezone,
  organizationId: slot.organizationId,
  consultationModes: slot.consultationModes,
});

/** One search result: a doctor and when they can see you next. */
export async function toDoctorSearchResult(
  row: { doctor: IDoctorProfile; slots: Slot[] },
  organizations: Map<string, { id: string; name: string; city?: string }>,
  mode?: string,
) {
  const { doctor, slots } = row;
  const plainPhoto = doctor.profilePhoto?.storageKey ? (doctor.toObject().profilePhoto as StoredAsset) : undefined;
  const fee = doctor.consultationFees?.find((f) => f.mode === (mode ?? 'in_person')) ?? doctor.consultationFees?.[0];
  const placeIds = [...new Set(slots.map((s) => s.organizationId))];
  return {
    id: String(doctor._id),
    displayName: ['Dr.', doctor.firstName, doctor.lastName].filter(Boolean).join(' '),
    primarySpecialization: doctor.primarySpecialization,
    additionalSpecializations: doctor.additionalSpecializations ?? [],
    yearsOfExperience: doctor.practiceStartYear ? Math.max(new Date().getFullYear() - doctor.practiceStartYear, 0) : null,
    languagesSpoken: doctor.languagesSpoken ?? [],
    averageRating: doctor.ratingSummary?.averageRating ?? 0,
    totalReviews: doctor.ratingSummary?.totalReviews ?? 0,
    consultationFee: fee ? { mode: fee.mode, amount: fee.amount, currency: fee.currency } : null,
    profilePhotoUrl: plainPhoto ? await getAssetUrl(plainPhoto, { expiresInSeconds: ASSET_URL_TTL_SECONDS }) : null,
    nextAvailableSlot: slots[0] ? slotView(slots[0]) : null,
    freeSlotsInRange: slots.length,
    organizations: placeIds.map((id) => organizations.get(id)).filter(Boolean),
  };
}
