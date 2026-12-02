import { z } from 'zod';
import { ALLERGY_SEVERITIES, MEDICATION_ROUTES } from '../patient-profile/patientProfile.model.js';
import {
  ANESTHESIA_TYPES,
  BLOOD_SUGAR_TYPES,
  DIAGNOSIS_SEVERITIES,
  DIAGNOSIS_STATUSES,
  DIAGNOSIS_TYPES,
  DOCUMENT_TYPES,
  LIMITS,
  MEDICATION_FORMS,
  MEDICATION_STATUSES,
  MEDICATION_TIMINGS,
  PROCEDURE_STATUSES,
  PROCEDURE_TYPES,
  RECORD_TYPES,
  REFERRAL_URGENCIES,
  RESULT_FLAGS,
  SYMPTOM_SEVERITIES,
  TEST_CATEGORIES,
  TEST_STATUSES,
  VISIT_TYPES,
} from './patientDiagnosis.model.js';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');
const entryId = { _id: objectId.optional() };
const text = (max: number) => z.string().trim().min(1, 'Cannot be empty').max(max);
const date = z.coerce.date({ error: 'Invalid date' });
/** Clinical events that already happened cannot be in the future (5 minutes of clock skew allowed). */
const pastDate = date.refine((value) => value.getTime() <= Date.now() + 5 * 60_000, 'Date cannot be in the future');
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max, `At most ${max} entries are allowed`);
const measure = (min: number, max: number) => z.number().min(min).max(max);

// ---------------------------------------------------------------------------
// Clinical sections
// ---------------------------------------------------------------------------

const symptomSchema = z
  .object({ ...entryId, name: text(200), duration: text(100).optional(), severity: z.enum(SYMPTOM_SEVERITIES).optional(), since: pastDate.optional(), notes: text(500).optional() })
  .strict();

const vitalsSchema = z
  .object({
    /** When the vitals were measured (default: now). */
    recordedAt: pastDate.optional(),
    temperatureC: measure(25, 45).optional(),
    pulseBpm: z.number().int().min(20).max(250).optional(),
    respiratoryRate: z.number().int().min(4).max(80).optional(),
    systolicBp: z.number().int().min(50).max(300).optional(),
    diastolicBp: z.number().int().min(20).max(200).optional(),
    spo2: measure(30, 100).optional(),
    heightCm: measure(20, 260).optional(),
    weightKg: measure(0.5, 400).optional(),
    bloodSugarMgDl: measure(10, 1000).optional(),
    bloodSugarType: z.enum(BLOOD_SUGAR_TYPES).optional(),
    painScore: z.number().int().min(0).max(10).optional(),
    notes: text(500).optional(),
  })
  .strict()
  .refine((v) => !v.systolicBp || !v.diastolicBp || v.diastolicBp < v.systolicBp, { path: ['diastolicBp'], message: 'Diastolic pressure must be lower than systolic' })
  .refine((v) => v.bloodSugarMgDl === undefined || Boolean(v.bloodSugarType), { path: ['bloodSugarType'], message: 'Say which blood sugar test it was' });

const examinationSchema = z
  .object({
    general: text(2000).optional(),
    systems: list(z.object({ ...entryId, system: text(100), findings: text(2000) }).strict(), LIMITS.examinationSystems).default([]),
    notes: text(2000).optional(),
  })
  .strict();

const diagnosisSchema = z
  .object({
    ...entryId,
    name: text(300),
    icdCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9.\-]{1,19}$/, 'Invalid ICD code').optional(),
    type: z.enum(DIAGNOSIS_TYPES).default('provisional'),
    status: z.enum(DIAGNOSIS_STATUSES).default('active'),
    severity: z.enum(DIAGNOSIS_SEVERITIES).optional(),
    onsetDate: pastDate.optional(),
    resolvedDate: pastDate.optional(),
    notes: text(1000).optional(),
  })
  .strict()
  .refine((d) => !d.onsetDate || !d.resolvedDate || d.resolvedDate >= d.onsetDate, { path: ['resolvedDate'], message: 'Cannot resolve before onset' });

const medicationSchema = z
  .object({
    ...entryId,
    name: text(200),
    genericName: text(200).optional(),
    form: z.enum(MEDICATION_FORMS).optional(),
    strength: text(100).optional(),
    dose: text(100).optional(),
    route: z.enum(MEDICATION_ROUTES).optional(),
    frequency: text(100).optional(),
    timing: z.enum(MEDICATION_TIMINGS).optional(),
    durationDays: z.number().int().min(1).max(3650).optional(),
    startDate: date.optional(),
    endDate: date.optional(),
    /** active = currently running. */
    status: z.enum(MEDICATION_STATUSES).default('active'),
    isLongTerm: z.boolean().default(false),
    instructions: text(500).optional(),
    stoppedReason: text(500).optional(),
  })
  .strict()
  .refine((m) => !m.startDate || !m.endDate || m.endDate >= m.startDate, { path: ['endDate'], message: 'A medicine cannot end before it starts' });

const procedureSchema = z
  .object({
    ...entryId,
    name: text(300),
    type: z.enum(PROCEDURE_TYPES).default('surgery'),
    status: z.enum(PROCEDURE_STATUSES).default('completed'),
    scheduledFor: date.optional(),
    performedAt: pastDate.optional(),
    hospital: text(200).optional(),
    surgeon: text(200).optional(),
    anesthesia: z.enum(ANESTHESIA_TYPES).optional(),
    bodySite: text(200).optional(),
    outcome: text(1000).optional(),
    complications: text(1000).optional(),
    notes: text(1000).optional(),
  })
  .strict()
  .refine((p) => p.status !== 'completed' || Boolean(p.performedAt), { path: ['performedAt'], message: 'When was it performed?' });

const labTestSchema = z
  .object({
    ...entryId,
    testName: text(200),
    category: z.enum(TEST_CATEGORIES).default('blood'),
    status: z.enum(TEST_STATUSES).default('ordered'),
    orderedAt: pastDate.optional(),
    sampleCollectedAt: pastDate.optional(),
    resultAt: pastDate.optional(),
    labName: text(200).optional(),
    results: list(
      z.object({ ...entryId, parameter: text(200), value: text(100), unit: text(50).optional(), referenceRange: text(100).optional(), flag: z.enum(RESULT_FLAGS).optional() }).strict(),
      LIMITS.testResults,
    ).default([]),
    impression: text(2000).optional(),
    notes: text(1000).optional(),
  })
  .strict();

const allergySchema = z.object({ ...entryId, allergen: text(200), reaction: text(300).optional(), severity: z.enum(ALLERGY_SEVERITIES).optional() }).strict();

const referralSchema = z
  .object({ ...entryId, toSpecialization: text(200), toDoctorName: text(200).optional(), reason: text(1000).optional(), urgency: z.enum(REFERRAL_URGENCIES).default('routine') })
  .strict();

const hospitalizationSchema = z
  .object({
    admittedAt: pastDate,
    dischargedAt: pastDate.optional(),
    hospital: text(200).optional(),
    ward: text(100).optional(),
    reason: text(1000).optional(),
    dischargeSummary: text(5000).optional(),
  })
  .strict()
  .refine((h) => !h.dischargedAt || h.dischargedAt >= h.admittedAt, { path: ['dischargedAt'], message: 'Discharge cannot be before admission' });

const followUpSchema = z.object({ isRequired: z.boolean(), date: date.optional(), notes: text(1000).optional() }).strict();

/** The clinical content of a record. */
const clinicalFields = {
  chiefComplaint: text(1000),
  historyOfPresentIllness: text(5000),
  symptoms: list(symptomSchema, LIMITS.symptoms),
  vitals: vitalsSchema,
  examination: examinationSchema,
  diagnoses: list(diagnosisSchema, LIMITS.diagnoses),
  allergiesNoted: list(allergySchema, LIMITS.allergies),
  medications: list(medicationSchema, LIMITS.medications),
  procedures: list(procedureSchema, LIMITS.procedures),
  labTests: list(labTestSchema, LIMITS.labTests),
  hospitalization: hospitalizationSchema,
  advice: text(3000),
  dietAdvice: text(2000),
  referrals: list(referralSchema, LIMITS.referrals),
  followUp: followUpSchema,
};

/** Where a non-platform record comes from (patient / admin entries). */
const originFields = {
  recordType: z.enum(RECORD_TYPES.filter((t) => t !== 'visit') as ['self_reported', 'external_record']).default('self_reported'),
  /** When it happened. */
  visitDate: pastDate,
  visitType: z.enum(VISIT_TYPES).default('opd'),
  /** Hospital / clinic where it happened. */
  facility: z.object({ name: text(200), city: text(100).optional(), phone: text(20).optional() }).strict().optional(),
  /** Doctor who treated the patient there. */
  doctorName: text(200).optional(),
};

type Shape = Record<string, z.ZodType>;
const allOptional = <T extends Shape>(shape: T) =>
  Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.optional()])) as { [K in keyof T]: z.ZodOptional<T[K]> };
/** On update `null` clears a section; lists can also be cleared with []. */
const allClearable = <T extends Shape>(shape: T) =>
  Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.nullable().optional()])) as { [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>> };
const notEmpty = (value: Record<string, unknown>) => Object.keys(value).filter((k) => k !== 'revisionReason').length > 0;
const hasContent = (value: Record<string, unknown>) =>
  Object.keys(clinicalFields).some((k) => value[k] !== undefined) || Boolean(value.doctorName) || Boolean(value.facility);

const revisionReason = { revisionReason: text(500).optional() };
const privateNotes = { privateNotes: text(5000) };

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/** POST /doctor : the doctor writes the record for a visit. */
export const doctorCreateSchema = z
  .object({
    appointmentId: objectId,
    /** Override the visit type taken from the appointment (e.g. emergency, ipd). */
    visitType: z.enum(VISIT_TYPES).optional(),
    ...allOptional(clinicalFields),
    ...allOptional(privateNotes),
  })
  .strict();

/** PATCH /doctor/:id : the doctor updates their own visit record. */
export const doctorUpdateSchema = z
  .object({ visitType: z.enum(VISIT_TYPES).optional(), ...allClearable(clinicalFields), ...allClearable(privateNotes), ...revisionReason })
  .strict()
  .refine(notEmpty, 'At least one field is required');

/** POST /me : the patient adds their own (self-reported / other hospital) record. */
export const patientCreateSchema = z
  .object({ ...originFields, ...allOptional(clinicalFields) })
  .strict()
  .refine(hasContent, 'Add at least one detail (diagnosis, medicine, surgery, test, ...)');

/** POST /admin : an admin adds a record for any patient. */
export const adminCreateSchema = z
  .object({ patientId: objectId, ...originFields, ...allOptional(clinicalFields), ...allOptional(privateNotes) })
  .strict()
  .refine(hasContent, 'Add at least one detail (diagnosis, medicine, surgery, test, ...)');

/** PATCH /admin/:id : an admin edits any record. */
export const adminUpdateSchema = z
  .object({
    visitDate: pastDate.optional(),
    visitType: z.enum(VISIT_TYPES).optional(),
    facility: originFields.facility.nullable(),
    doctorName: text(200).nullable().optional(),
    ...allClearable(clinicalFields),
    ...allClearable(privateNotes),
    ...revisionReason,
  })
  .strict()
  .refine(notEmpty, 'At least one field is required');

/** Multipart fields sent with a document upload. */
export const documentMetaSchema = z
  .object({
    title: text(200),
    type: z.enum(DOCUMENT_TYPES).default('other'),
    documentDate: pastDate.optional(),
    notes: text(1000).optional(),
  })
  .strict();

export const recordIdParamSchema = z.object({ id: objectId });
export const documentParamSchema = z.object({ id: objectId, documentId: objectId });
export const labTestParamSchema = z.object({ id: objectId, itemId: objectId });
export const patientIdParamSchema = z.object({ patientId: objectId });

const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

export const recordListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    recordType: z.enum(RECORD_TYPES).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    doctorId: objectId.optional(),
    /** Search diagnoses, complaints, medicines, tests and surgeries. */
    search: z.string().trim().max(100).optional(),
    // admin only
    patientId: objectId.optional(),
    includeDeleted: booleanQuery.optional(),
    onlyDeleted: booleanQuery.optional(),
  })
  .strict();

export type DoctorCreateInput = z.infer<typeof doctorCreateSchema>;
export type DoctorUpdateInput = z.infer<typeof doctorUpdateSchema>;
export type PatientCreateInput = z.infer<typeof patientCreateSchema>;
export type AdminCreateInput = z.infer<typeof adminCreateSchema>;
export type AdminUpdateInput = z.infer<typeof adminUpdateSchema>;
export type DocumentMeta = z.infer<typeof documentMetaSchema>;
export type RecordListQuery = z.infer<typeof recordListSchema>;
