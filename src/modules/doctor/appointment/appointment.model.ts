import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { storedAssetSchema, type StoredAsset } from '../../file-manager/index.js';
import { CONSULTATION_MODES } from '../doctor-profile/doctorProfile.model.js';
import { GENDERS } from '../../Patient/patient-profile/patientProfile.model.js';

/**
 * Appointment between a patient and a doctor.
 *
 * Booking works like checking out a food order:
 *   1. the patient picks a free slot (generated from the doctor's availability schedule)
 *   2. the slot is HELD for a few minutes while they finish (status `held`, `expiresAt`)
 *   3. on confirm the server re-checks that the slot and the doctor are still available,
 *      and only then the appointment becomes `confirmed`.
 * A hold nobody confirms lapses to `expired` and frees the slot.
 *
 * Field coverage follows the HL7 FHIR "Appointment" resource (status, type, priority,
 * reason, participants, start/end, cancellation reason, follow-up link, patient
 * instructions) plus what production booking platforms track (slot capacity, clinic
 * token, rescheduling, teleconsultation, reminders, audit history).
 *
 * Payments are intentionally not part of this model.
 */

// ---------------------------------------------------------------------------
// Allowed values
// ---------------------------------------------------------------------------

/**
 * held:            slot reserved while the patient completes booking (expires at `expiresAt`)
 * confirmed:       booked; the slot and the doctor were available at confirmation
 * checked_in:      patient arrived at the clinic / joined the waiting room
 * in_progress:     consultation running
 * completed:       consultation finished
 * cancelled:       cancelled by patient, doctor, organization, admin or system
 * no_show:         patient did not attend
 * expired:         hold lapsed without confirmation
 */
export const APPOINTMENT_STATUSES = [
  'held',
  'confirmed',
  'checked_in',
  'in_progress',
  'completed',
  'cancelled',
  'no_show',
  'expired',
] as const;

/** Statuses that no longer occupy a bookable slot. */
export const SLOT_RELEASING_STATUSES = ['cancelled', 'expired'] as const;

/** Statuses after which the appointment can no longer change. */
export const FINAL_STATUSES = ['completed', 'cancelled', 'no_show', 'expired'] as const;

export const APPOINTMENT_TYPES = [
  'new_consultation',
  'follow_up',
  'routine_checkup',
  'second_opinion',
  'report_review',
  'procedure',
  'vaccination',
  'emergency',
] as const;

export const PRIORITIES = ['routine', 'urgent', 'emergency'] as const;

export const BOOKING_SOURCES = ['patient_app', 'patient_web', 'doctor', 'admin', 'front_desk', 'walk_in', 'phone'] as const;

/** Statuses in which the appointment is still upcoming / bookable-side active. */
export const ACTIVE_STATUSES = ['held', 'confirmed', 'checked_in', 'in_progress'] as const;

/** `organization` = the organization's creator / front desk. */
export const ACTOR_ROLES = ['patient', 'doctor', 'organization', 'admin', 'system'] as const;

export const CANCELLATION_CATEGORIES = [
  'patient_request',
  'doctor_unavailable',
  'clinic_closed',
  'emergency',
  'duplicate_booking',
  'no_confirmation',
  'rescheduled_elsewhere',
  'other',
] as const;

export const TELECONSULT_PROVIDERS = ['in_app', 'zoom', 'google_meet', 'jitsi', 'whatsapp', 'phone', 'other'] as const;

export const REMINDER_CHANNELS = ['sms', 'email', 'whatsapp', 'push'] as const;

export const REMINDER_TYPES = [
  'booking_confirmation',
  'reminder_24h',
  'reminder_1h',
  'reschedule_notice',
  'cancellation_notice',
  'follow_up_due',
  'review_request',
  /** The doctor can no longer attend the booked time. */
  'availability_notice',
] as const;

/**
 * scheduled: waiting for its time
 * sending:   claimed by a worker (reclaimed if the worker dies, see the reminder sender)
 * sent / failed / skipped: final
 */
export const REMINDER_STATUSES = ['scheduled', 'sending', 'sent', 'failed', 'skipped'] as const;

export const LIMITS = {
  symptoms: 20,
  attachments: 10,
  rescheduleHistory: 10,
  statusHistory: 50,
  reminders: 20,
} as const;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface AppointmentAddress {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  district?: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface GeoPoint {
  type: 'Point';
  /** [longitude, latitude] */
  coordinates: [number, number];
}

/** Patient details as they were at booking time (kept even if the profile changes). */
export interface PatientSnapshot {
  fullName: string;
  gender?: Values<typeof GENDERS>;
  dateOfBirth?: Date;
  ageYears?: number;
  phone: string;
  email?: string;
}

/** Doctor details as they were at booking time (needed on bills, prescriptions and records). */
export interface DoctorSnapshot {
  displayName: string;
  primarySpecialization: string;
  qualifications?: string;
  registrationCouncil?: string;
  registrationNumber?: string;
}

/** Where the consultation happens, copied from the doctor's practice location. */
export interface LocationSnapshot {
  name: string;
  type?: string;
  address?: AppointmentAddress;
  location?: GeoPoint;
  phone?: string;
}

export interface Teleconsultation {
  provider: Values<typeof TELECONSULT_PROVIDERS>;
  meetingId?: string;
  /** Link the patient joins with. */
  joinUrl?: string;
  /** Host link for the doctor; hidden from normal queries. */
  hostUrl?: string;
  /** Hidden from normal queries. */
  passcode?: string;
  doctorJoinedAt?: Date;
  patientJoinedAt?: Date;
  startedAt?: Date;
  endedAt?: Date;
  recordingConsent?: boolean;
}

export interface Cancellation {
  cancelledByRole: Values<typeof ACTOR_ROLES>;
  cancelledByUserId?: Types.ObjectId;
  category: Values<typeof CANCELLATION_CATEGORIES>;
  reason?: string;
  cancelledAt: Date;
  /** Cancelled by the patient shortly before the visit (see LATE_CANCELLATION_HOURS). */
  isLateCancellation?: boolean;
}

/** Set when the doctor stopped being available for a booked time (leave, schedule change, suspension). */
export interface AvailabilityIssue {
  reason: string;
  detectedAt: Date;
}

export interface RescheduleEntry {
  fromStart: Date;
  fromEnd: Date;
  toStart: Date;
  toEnd: Date;
  rescheduledByRole: Values<typeof ACTOR_ROLES>;
  rescheduledByUserId?: Types.ObjectId;
  reason?: string;
  rescheduledAt: Date;
}

export interface StatusChange {
  from?: Values<typeof APPOINTMENT_STATUSES>;
  to: Values<typeof APPOINTMENT_STATUSES>;
  changedByRole: Values<typeof ACTOR_ROLES>;
  changedByUserId?: Types.ObjectId;
  reason?: string;
  changedAt: Date;
}

export interface Reminder {
  _id?: Types.ObjectId;
  type: Values<typeof REMINDER_TYPES>;
  channel: Values<typeof REMINDER_CHANNELS>;
  scheduledFor: Date;
  status: Values<typeof REMINDER_STATUSES>;
  sentAt?: Date;
  /** Failure message, or why it was skipped. */
  error?: string;
  attempts: number;
  /** Set while a worker is sending it; a stale claim is taken over by another worker. */
  claimedAt?: Date;
  claimId?: string;
  messageId?: string;
}

export interface FollowUp {
  isRecommended: boolean;
  recommendedDate?: Date;
  notes?: string;
  /** The follow-up appointment once it is booked. */
  appointmentId?: Types.ObjectId;
}

export interface Consents {
  /** Required for video/audio/chat consultations (Telemedicine Practice Guidelines). */
  teleconsultationConsentAt?: Date;
  /** Patient agreed to share their health records with this doctor. */
  recordsSharingConsentAt?: Date;
}

export interface IAppointment extends Document {
  /** Human-friendly booking reference, e.g. "APK7M2X9QA". */
  appointmentNumber: string;

  // Participants
  patientId: Types.ObjectId;
  patientUserId: Types.ObjectId;
  doctorId: Types.ObjectId;
  doctorUserId: Types.ObjectId;
  patientSnapshot: PatientSnapshot;
  doctorSnapshot: DoctorSnapshot;

  // What kind of visit
  appointmentType: Values<typeof APPOINTMENT_TYPES>;
  consultationMode: Values<typeof CONSULTATION_MODES>;
  priority: Values<typeof PRIORITIES>;
  specialization?: string;
  serviceName?: string;

  // Where
  /** The organization (hospital/clinic) the patient visits, when the location belongs to one. */
  organizationId?: Types.ObjectId;
  /** `_id` of the doctor's practice location used for this visit. */
  practiceLocationId?: Types.ObjectId;
  locationSnapshot?: LocationSnapshot;
  homeVisitAddress?: AppointmentAddress;
  homeVisitLocation?: GeoPoint;

  // When
  scheduledStart: Date;
  scheduledEnd: Date;
  durationMinutes: number;
  timezone: string;
  /** Local calendar date of the visit in `timezone` (YYYY-MM-DD). */
  localDate: string;
  /** The availability schedule the slot came from. */
  scheduleId?: Types.ObjectId;
  /** Position inside a multi-patient slot (1..maxPatientsPerSlot). */
  slotSequence: number;
  /** Clinic queue number for the day. */
  tokenNumber?: number;
  /** Derived: true while the appointment occupies its slot. */
  holdsSlot: boolean;
  /** When a hold lapses if it is not confirmed. */
  expiresAt?: Date;
  /** Client-supplied key that makes retried booking requests return the same appointment. */
  idempotencyKey?: string;
  /** The doctor is no longer available at this time; the patient should reschedule or cancel. */
  availabilityIssue?: AvailabilityIssue;

  // Status
  status: Values<typeof APPOINTMENT_STATUSES>;
  confirmedAt?: Date;
  checkedInAt?: Date;
  consultationStartedAt?: Date;
  consultationEndedAt?: Date;
  completedAt?: Date;
  noShowMarkedAt?: Date;
  noShowMarkedBy?: Types.ObjectId;

  // Reason for visit (patient intake)
  reasonForVisit?: string;
  symptoms: string[];
  symptomsSince?: string;
  patientNotes?: string;
  attachments: StoredAsset[];

  // Doctor side
  /** Instructions shown to the patient before the visit (e.g. "fast for 8 hours"). */
  patientInstructions?: string;
  /** Private doctor notes; hidden from normal queries. */
  doctorNotes?: string;
  /** Clinic / admin notes; hidden from normal queries. */
  internalNotes?: string;

  // Teleconsultation
  teleconsultation?: Teleconsultation;
  consents: Consents;

  // Changes
  cancellation?: Cancellation;
  rescheduleCount: number;
  rescheduleHistory: RescheduleEntry[];
  statusHistory: StatusChange[];

  // Follow-up & outcomes
  /** The earlier appointment this one follows up on. */
  parentAppointmentId?: Types.ObjectId;
  followUp?: FollowUp;
  /** Future prescriptions module. */
  prescriptionId?: Types.ObjectId;
  reviewId?: Types.ObjectId;

  // Notifications
  reminders: Reminder[];

  // Booking metadata
  bookingSource: Values<typeof BOOKING_SOURCES>;
  bookedByRole: Values<typeof ACTOR_ROLES>;
  bookedByUserId: Types.ObjectId;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

const str = (maxlength: number, required = false) => ({
  type: String,
  trim: true,
  maxlength,
  ...(required ? { required: true } : {}),
});

const oneOf = <T extends readonly string[]>(values: T, required = false) => ({
  type: String,
  enum: values as unknown as string[],
  ...(required ? { required: true } : {}),
});

const ref = (model: string, required = false) => ({
  type: Schema.Types.ObjectId,
  ref: model,
  ...(required ? { required: true } : {}),
});

const sub = <T>(definition: Record<string, unknown>) => new Schema<T>(definition, { _id: true });

const embedded = <T>(definition: Record<string, unknown>) => new Schema<T>(definition, { _id: false });

const bounded = (max: number) => ({
  validator: (value: unknown[]) => !Array.isArray(value) || value.length <= max,
  message: `At most ${max} entries are allowed`,
});

const listOf = <T>(item: T, max: number) => ({ type: [item], default: [], validate: bounded(max) });

// ---------------------------------------------------------------------------
// Sub-schemas
// ---------------------------------------------------------------------------

const addressSchema = embedded<AppointmentAddress>({
  line1: str(200, true),
  line2: str(200),
  landmark: str(200),
  city: str(100, true),
  district: str(100),
  state: str(100, true),
  postalCode: str(20, true),
  country: str(100, true),
});

const geoPointSchema = embedded<GeoPoint>({
  type: { type: String, enum: ['Point'], required: true, default: 'Point' },
  coordinates: {
    type: [Number],
    required: true,
    validate: {
      validator: (value: number[]) =>
        Array.isArray(value) &&
        value.length === 2 &&
        value[0] >= -180 && value[0] <= 180 &&
        value[1] >= -90 && value[1] <= 90,
      message: 'Coordinates must be [longitude, latitude]',
    },
  },
});

const patientSnapshotSchema = embedded<PatientSnapshot>({
  fullName: str(300, true),
  gender: oneOf(GENDERS),
  dateOfBirth: Date,
  ageYears: { type: Number, min: 0, max: 150 },
  phone: str(20, true),
  email: { ...str(254), lowercase: true },
});

const doctorSnapshotSchema = embedded<DoctorSnapshot>({
  displayName: str(300, true),
  primarySpecialization: str(200, true),
  qualifications: str(500),
  registrationCouncil: str(200),
  registrationNumber: str(50),
});

const locationSnapshotSchema = embedded<LocationSnapshot>({
  name: str(200, true),
  type: str(50),
  address: { type: addressSchema },
  location: { type: geoPointSchema },
  phone: str(20),
});

const teleconsultationSchema = embedded<Teleconsultation>({
  provider: oneOf(TELECONSULT_PROVIDERS, true),
  meetingId: str(200),
  joinUrl: str(1000),
  hostUrl: { ...str(1000), select: false },
  passcode: { ...str(100), select: false },
  doctorJoinedAt: Date,
  patientJoinedAt: Date,
  startedAt: Date,
  endedAt: Date,
  recordingConsent: Boolean,
});

const consentsSchema = embedded<Consents>({
  teleconsultationConsentAt: Date,
  recordsSharingConsentAt: Date,
});

const cancellationSchema = embedded<Cancellation>({
  cancelledByRole: oneOf(ACTOR_ROLES, true),
  cancelledByUserId: ref('User'),
  category: oneOf(CANCELLATION_CATEGORIES, true),
  reason: str(1000),
  cancelledAt: { type: Date, required: true },
  isLateCancellation: Boolean,
});

const availabilityIssueSchema = embedded<AvailabilityIssue>({
  reason: str(500, true),
  detectedAt: { type: Date, required: true },
});

const rescheduleEntrySchema = sub<RescheduleEntry>({
  fromStart: { type: Date, required: true },
  fromEnd: { type: Date, required: true },
  toStart: { type: Date, required: true },
  toEnd: { type: Date, required: true },
  rescheduledByRole: oneOf(ACTOR_ROLES, true),
  rescheduledByUserId: ref('User'),
  reason: str(1000),
  rescheduledAt: { type: Date, required: true },
});

const statusChangeSchema = sub<StatusChange>({
  from: oneOf(APPOINTMENT_STATUSES),
  to: oneOf(APPOINTMENT_STATUSES, true),
  changedByRole: oneOf(ACTOR_ROLES, true),
  changedByUserId: ref('User'),
  reason: str(1000),
  changedAt: { type: Date, required: true },
});

const reminderSchema = sub<Reminder>({
  type: oneOf(REMINDER_TYPES, true),
  channel: oneOf(REMINDER_CHANNELS, true),
  scheduledFor: { type: Date, required: true },
  status: { ...oneOf(REMINDER_STATUSES), default: 'scheduled' },
  sentAt: Date,
  error: str(500),
  attempts: { type: Number, default: 0, min: 0 },
  claimedAt: Date,
  claimId: str(64),
  messageId: str(300),
});

const followUpSchema = embedded<FollowUp>({
  isRecommended: { type: Boolean, default: false },
  recommendedDate: Date,
  notes: str(1000),
  appointmentId: ref('Appointment'),
});

// ---------------------------------------------------------------------------
// Appointment
// ---------------------------------------------------------------------------

const AppointmentSchema = new Schema<IAppointment>(
  {
    appointmentNumber: { type: String, required: true, trim: true, uppercase: true },

    // Participants
    patientId: ref('PatientProfile', true),
    patientUserId: ref('User', true),
    doctorId: ref('DoctorProfile', true),
    doctorUserId: ref('User', true),
    patientSnapshot: { type: patientSnapshotSchema, required: true },
    doctorSnapshot: { type: doctorSnapshotSchema, required: true },

    // What kind of visit
    appointmentType: { ...oneOf(APPOINTMENT_TYPES), default: 'new_consultation' },
    consultationMode: oneOf(CONSULTATION_MODES, true),
    priority: { ...oneOf(PRIORITIES), default: 'routine' },
    specialization: str(200),
    serviceName: str(200),

    // Where
    organizationId: ref('Organization'),
    practiceLocationId: { type: Schema.Types.ObjectId },
    locationSnapshot: { type: locationSnapshotSchema },
    homeVisitAddress: { type: addressSchema },
    homeVisitLocation: { type: geoPointSchema },

    // When
    scheduledStart: { type: Date, required: true },
    scheduledEnd: { type: Date, required: true },
    durationMinutes: { type: Number, min: 5, max: 480 },
    timezone: { ...str(50), default: 'Asia/Kolkata' },
    localDate: { type: String, required: true, match: [/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format'] },
    scheduleId: ref('DoctorAvailability'),
    slotSequence: { type: Number, min: 1, max: 100, default: 1 },
    tokenNumber: { type: Number, min: 1 },
    holdsSlot: { type: Boolean, default: true },
    expiresAt: Date,
    idempotencyKey: str(100),
    availabilityIssue: { type: availabilityIssueSchema },

    // Status
    status: { ...oneOf(APPOINTMENT_STATUSES), default: 'held' },
    confirmedAt: Date,
    checkedInAt: Date,
    consultationStartedAt: Date,
    consultationEndedAt: Date,
    completedAt: Date,
    noShowMarkedAt: Date,
    noShowMarkedBy: ref('User'),

    // Reason for visit
    reasonForVisit: str(1000),
    symptoms: listOf(str(200), LIMITS.symptoms),
    symptomsSince: str(100),
    patientNotes: str(2000),
    attachments: listOf(storedAssetSchema, LIMITS.attachments),

    // Doctor side
    patientInstructions: str(2000),
    doctorNotes: { ...str(5000), select: false },
    internalNotes: { ...str(2000), select: false },

    // Teleconsultation
    teleconsultation: { type: teleconsultationSchema },
    consents: { type: consentsSchema, default: () => ({}) },

    // Changes
    cancellation: { type: cancellationSchema },
    rescheduleCount: { type: Number, default: 0, min: 0 },
    rescheduleHistory: listOf(rescheduleEntrySchema, LIMITS.rescheduleHistory),
    statusHistory: listOf(statusChangeSchema, LIMITS.statusHistory),

    // Follow-up & outcomes
    parentAppointmentId: ref('Appointment'),
    followUp: { type: followUpSchema },
    prescriptionId: ref('Prescription'),
    reviewId: ref('DoctorReview'),

    // Notifications
    reminders: listOf(reminderSchema, LIMITS.reminders),

    // Booking metadata
    bookingSource: { ...oneOf(BOOKING_SOURCES), default: 'patient_app' },
    bookedByRole: oneOf(ACTOR_ROLES, true),
    bookedByUserId: ref('User', true),
    createdBy: ref('User', true),
    updatedBy: ref('User', true),
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Derived values & cross-field rules
// ---------------------------------------------------------------------------

const ONLINE_MODES = ['video', 'audio', 'chat'];
const ATTENDED_STATUSES = ['checked_in', 'in_progress', 'completed'];
const before = (a?: Date, b?: Date) => Boolean(a && b && b < a);

AppointmentSchema.pre('validate', function () {
  // Derived fields
  this.holdsSlot = !(SLOT_RELEASING_STATUSES as readonly string[]).includes(this.status);
  if (this.scheduledStart && this.scheduledEnd) {
    this.durationMinutes = Math.round((this.scheduledEnd.getTime() - this.scheduledStart.getTime()) / 60_000);
  }

  // Time
  if (this.scheduledStart && this.scheduledEnd && this.scheduledEnd <= this.scheduledStart) {
    this.invalidate('scheduledEnd', 'Appointment end must be after its start');
  }
  if (before(this.consultationStartedAt, this.consultationEndedAt)) {
    this.invalidate('consultationEndedAt', 'Consultation cannot end before it started');
  }
  if (before(this.teleconsultation?.startedAt, this.teleconsultation?.endedAt)) {
    this.invalidate('teleconsultation.endedAt', 'Call cannot end before it started');
  }

  // Where
  if (this.consultationMode === 'home_visit' && !this.homeVisitAddress) {
    this.invalidate('homeVisitAddress', 'A home visit needs the patient address');
  }
  if (this.consultationMode === 'in_person' && !this.practiceLocationId && !this.organizationId) {
    this.invalidate('organizationId', 'An in-person appointment needs the organization or practice location the patient visits');
  }

  // Online consultations need patient consent once booked (Telemedicine Practice Guidelines)
  const pastHold = !['held', 'cancelled', 'expired'].includes(this.status);
  if (ONLINE_MODES.includes(this.consultationMode) && pastHold && !this.consents?.teleconsultationConsentAt) {
    this.invalidate('consents.teleconsultationConsentAt', 'The patient must consent to teleconsultation');
  }

  // Status requirements
  if (this.status === 'held' && !this.expiresAt) {
    this.invalidate('expiresAt', 'A held slot needs an expiry time');
  }
  if (this.status !== 'held' && this.status !== 'expired' && this.status !== 'cancelled' && !this.confirmedAt) {
    this.invalidate('confirmedAt', 'Confirmation time is required once an appointment is confirmed');
  }
  if (this.status === 'cancelled' && !this.cancellation) {
    this.invalidate('cancellation', 'Cancellation details are required for a cancelled appointment');
  }
  if (this.status !== 'cancelled' && this.cancellation) {
    this.invalidate('cancellation', 'Only a cancelled appointment can have cancellation details');
  }
  if (ATTENDED_STATUSES.includes(this.status) && !this.checkedInAt && this.consultationMode === 'in_person') {
    this.invalidate('checkedInAt', 'Check-in time is required once the patient has arrived');
  }
  if (['in_progress', 'completed'].includes(this.status) && !this.consultationStartedAt) {
    this.invalidate('consultationStartedAt', 'Consultation start time is required');
  }
  if (this.status === 'completed' && !this.completedAt) {
    this.invalidate('completedAt', 'Completion time is required for a completed appointment');
  }
  if (this.status === 'no_show' && !this.noShowMarkedAt) {
    this.invalidate('noShowMarkedAt', 'No-show time is required');
  }

  // History
  // History keeps the latest entries only, so the count may exceed it but never fall below it.
  if (this.rescheduleCount < this.rescheduleHistory.length) {
    this.invalidate('rescheduleCount', 'Reschedule count cannot be lower than the reschedule history');
  }
  if (this.parentAppointmentId && this.parentAppointmentId.equals(this._id as Types.ObjectId)) {
    this.invalidate('parentAppointmentId', 'An appointment cannot follow up on itself');
  }
});

// Keep `holdsSlot` correct when the status is changed with updateOne / findOneAndUpdate
// (those skip the validate hook above); a stale `holdsSlot` would keep a cancelled slot blocked.
AppointmentSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], function () {
  const update = this.getUpdate() as Record<string, any> | null;
  if (!update || Array.isArray(update)) return;
  const status = update.$set?.status ?? update.status;
  if (typeof status === 'string') this.set('holdsSlot', !(SLOT_RELEASING_STATUSES as readonly string[]).includes(status));
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

AppointmentSchema.index({ appointmentNumber: 1 }, { unique: true });

// Retried booking requests (double tap, network retry) find the appointment they already made.
AppointmentSchema.index(
  { patientUserId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);
// "One booking per doctor per day" and day views.
AppointmentSchema.index({ patientId: 1, doctorId: 1, localDate: 1 });
AppointmentSchema.index({ doctorId: 1, localDate: 1 });
// Appointments the doctor can no longer attend.
AppointmentSchema.index({ doctorId: 1, 'availabilityIssue.detectedAt': 1 }, { sparse: true });

// No double booking: each position in a doctor's slot can be held by one active appointment.
AppointmentSchema.index(
  { doctorId: 1, scheduledStart: 1, slotSequence: 1 },
  { unique: true, partialFilterExpression: { holdsSlot: true } },
);
// A patient cannot hold two active bookings with the same doctor at the same time.
AppointmentSchema.index(
  { patientId: 1, doctorId: 1, scheduledStart: 1 },
  { unique: true, partialFilterExpression: { holdsSlot: true } },
);

// Patient: "my appointments"; doctor: calendar / day view; clinic: location schedule.
AppointmentSchema.index({ patientUserId: 1, scheduledStart: -1 });
AppointmentSchema.index({ patientId: 1, status: 1, scheduledStart: -1 });
AppointmentSchema.index({ doctorId: 1, scheduledStart: 1 });
AppointmentSchema.index({ doctorId: 1, status: 1, scheduledStart: 1 });
AppointmentSchema.index({ doctorUserId: 1, scheduledStart: 1 });
AppointmentSchema.index({ practiceLocationId: 1, scheduledStart: 1 });
// Organization: day schedule / patient flow across all its doctors.
AppointmentSchema.index({ organizationId: 1, scheduledStart: 1 });
AppointmentSchema.index({ organizationId: 1, status: 1, scheduledStart: 1 });

// Admin & background jobs.
AppointmentSchema.index({ status: 1, scheduledStart: 1 });
AppointmentSchema.index({ status: 1, expiresAt: 1 });
AppointmentSchema.index({ 'reminders.status': 1, 'reminders.scheduledFor': 1 });
AppointmentSchema.index({ parentAppointmentId: 1 });

export const Appointment: Model<IAppointment> =
  mongoose.models.Appointment || mongoose.model<IAppointment>('Appointment', AppointmentSchema);
