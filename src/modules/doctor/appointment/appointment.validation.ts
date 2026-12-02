import { z } from 'zod';
import { SCHEDULE_CONSULTATION_MODES } from '../doctor-availability/doctorAvailability.model.js';
import { APPOINTMENT_STATUSES, APPOINTMENT_TYPES, CANCELLATION_CATEGORIES, LIMITS } from './appointment.model.js';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');
const text = (max: number) => z.string().trim().min(1, 'Cannot be empty').max(max);

/** An exact instant with a time zone, e.g. "2026-12-07T09:00:00+05:30" (send back the slot's `start`). */
const instant = z.iso
  .datetime({ offset: true, message: 'Use an ISO date-time with a time zone, e.g. the `start` of a slot' })
  .transform((value) => new Date(value));

const localDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');

/** Same key for retries of the same booking: the server returns the first result instead of booking twice. */
const idempotencyKey = z
  .string()
  .trim()
  .min(8, 'Idempotency key must be at least 8 characters')
  .max(100)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency key may only contain letters, digits and . _ : -');

/** What the patient tells the doctor before the visit. */
const intakeFields = {
  appointmentType: z.enum(APPOINTMENT_TYPES).optional(),
  reasonForVisit: text(1000).optional(),
  symptoms: z.array(text(200)).max(LIMITS.symptoms).optional(),
  symptomsSince: text(100).optional(),
  patientNotes: text(2000).optional(),
  /** Required (true) for video / audio / chat consultations. */
  teleconsultationConsent: z.literal(true).optional(),
  recordsSharingConsent: z.literal(true).optional(),
};

/** POST /holds and POST / : pick a slot. */
export const bookingSchema = z
  .object({
    doctorId: objectId,
    /** The `start` of a slot from GET /api/doctor/availability/doctors/:doctorId/slots. */
    start: instant,
    organizationId: objectId.optional(),
    consultationMode: z.enum(SCHEDULE_CONSULTATION_MODES).default('in_person'),
    /** The earlier appointment this visit follows up on. */
    parentAppointmentId: objectId.optional(),
    idempotencyKey: idempotencyKey.optional(),
    ...intakeFields,
  })
  .strict();

/** POST /admin/book: an admin / front desk books for a patient (confirmed straight away). */
export const adminBookingSchema = bookingSchema
  .extend({
    /** The patient's profile id (PatientProfile._id). */
    patientId: objectId,
    bookingSource: z.enum(['admin', 'front_desk', 'phone', 'walk_in']).default('admin'),
  })
  .strict();

/** POST /holds/:id/confirm: optional last details before confirming. */
export const confirmSchema = z.preprocess((v) => v ?? {}, z.object(intakeFields).strict());

export const cancelSchema = z.preprocess((v) => v ?? {}, z
  .object({
    reason: text(1000).optional(),
    category: z.enum(CANCELLATION_CATEGORIES).optional(),
  })
  .strict());

export const rescheduleSchema = z
  .object({
    /** The `start` of a free slot for the same doctor. */
    start: instant,
    reason: text(1000).optional(),
  })
  .strict();

export const completeSchema = z.preprocess((v) => v ?? {}, z
  .object({
    followUp: z
      .object({
        isRecommended: z.boolean(),
        recommendedDate: z.coerce.date().optional(),
        notes: text(1000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict());

/** Notes; `null` clears. Who may set which note is decided by the service. */
export const notesSchema = z
  .object({
    patientInstructions: text(2000).nullable().optional(),
    doctorNotes: text(5000).nullable().optional(),
    internalNotes: text(2000).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

export const appointmentIdParamSchema = z.object({ id: objectId });

const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

export const appointmentListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    /** One status or a comma-separated list. */
    status: z
      .string()
      .trim()
      .transform((value) => value.split(',').map((s) => s.trim()).filter(Boolean))
      .pipe(z.array(z.enum(APPOINTMENT_STATUSES)).min(1))
      .optional(),
    /** upcoming: from now on; past: before now. */
    when: z.enum(['upcoming', 'past', 'all']).default('all'),
    date: localDate.optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    doctorId: objectId.optional(),
    organizationId: objectId.optional(),
    patientId: objectId.optional(),
    /** Only appointments whose doctor is no longer available. */
    needsAttention: booleanQuery.optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

/** GET /search : find doctors to book (like browsing restaurants). */
export const doctorSearchSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(20).default(10),
    specialization: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    organizationId: objectId.optional(),
    mode: z.enum(SCHEDULE_CONSULTATION_MODES).optional(),
    /** First day to look for availability (default: today). */
    date: localDate.optional(),
    /** Hide doctors with no free slot in the next days. */
    availableOnly: booleanQuery.default(false),
  })
  .strict();

export type BookingInput = z.infer<typeof bookingSchema>;
export type AdminBookingInput = z.infer<typeof adminBookingSchema>;
export type ConfirmInput = z.infer<typeof confirmSchema>;
export type CancelInput = z.infer<typeof cancelSchema>;
export type RescheduleInput = z.infer<typeof rescheduleSchema>;
export type CompleteInput = z.infer<typeof completeSchema>;
export type NotesInput = z.infer<typeof notesSchema>;
export type AppointmentListQuery = z.infer<typeof appointmentListSchema>;
export type DoctorSearchQuery = z.infer<typeof doctorSearchSchema>;
