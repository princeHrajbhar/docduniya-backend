import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { storedAssetSchema, type StoredAsset } from '../../file-manager/index.js';
import { ALLERGY_SEVERITIES, MEDICATION_ROUTES } from '../patient-profile/patientProfile.model.js';

/**
 * One entry in a patient's medical history: what was found and done at one visit.
 *
 * A doctor writes it after examining the patient (linked to the appointment, one record per
 * visit) and keeps updating it during and after the visit. Patients can add their own
 * records (e.g. reports from another hospital). Read together, the records form the
 * patient's diagnosis history: conditions, running medicines, surgeries, tests and reports.
 *
 * Every point in time is stored: the visit itself (date, check-in, consultation start/end),
 * vitals, medicine start/end, surgery dates, test order/result times, report uploads and
 * every later change (`revisions`).
 */

// ---------------------------------------------------------------------------
// Allowed values
// ---------------------------------------------------------------------------

/** Who wrote the record. */
export const RECORD_SOURCES = ['doctor', 'patient', 'admin'] as const;

/**
 * visit:           a consultation on this platform (doctor, linked to an appointment)
 * self_reported:   the patient's own entry (old illness, surgery, medicine)
 * external_record: a record from another hospital / doctor, entered by the patient or admin
 */
export const RECORD_TYPES = ['visit', 'self_reported', 'external_record'] as const;

export const VISIT_TYPES = ['opd', 'ipd', 'emergency', 'teleconsultation', 'home_visit', 'follow_up', 'day_care'] as const;

export const SYMPTOM_SEVERITIES = ['mild', 'moderate', 'severe'] as const;

/** provisional: working diagnosis; differential: one of the possibilities; final: confirmed. */
export const DIAGNOSIS_TYPES = ['provisional', 'differential', 'final'] as const;
export const DIAGNOSIS_STATUSES = ['active', 'chronic', 'recurring', 'resolved', 'ruled_out'] as const;
export const DIAGNOSIS_SEVERITIES = ['mild', 'moderate', 'severe', 'critical'] as const;

export const MEDICATION_FORMS = [
  'tablet', 'capsule', 'syrup', 'suspension', 'injection', 'inhaler', 'drops', 'ointment', 'cream', 'gel',
  'patch', 'powder', 'spray', 'suppository', 'other',
] as const;
export const MEDICATION_TIMINGS = ['before_food', 'after_food', 'with_food', 'empty_stomach', 'bedtime', 'as_needed', 'any_time'] as const;
/** active = the medicine is currently running. */
export const MEDICATION_STATUSES = ['active', 'completed', 'stopped', 'on_hold'] as const;

export const PROCEDURE_TYPES = ['surgery', 'minor_procedure', 'diagnostic_procedure', 'therapeutic_procedure', 'dental', 'other'] as const;
export const PROCEDURE_STATUSES = ['advised', 'scheduled', 'completed', 'cancelled'] as const;
export const ANESTHESIA_TYPES = ['general', 'spinal', 'epidural', 'regional', 'local', 'sedation', 'none'] as const;

export const TEST_CATEGORIES = [
  'blood', 'urine', 'stool', 'imaging', 'xray', 'ultrasound', 'ct', 'mri', 'ecg', 'echo', 'biopsy',
  'pathology', 'microbiology', 'genetic', 'other',
] as const;
export const TEST_STATUSES = ['ordered', 'sample_collected', 'completed', 'cancelled'] as const;
export const RESULT_FLAGS = ['normal', 'low', 'high', 'abnormal', 'critical'] as const;
export const BLOOD_SUGAR_TYPES = ['fasting', 'random', 'post_prandial', 'hba1c'] as const;

export const DOCUMENT_TYPES = [
  'lab_report', 'imaging_report', 'prescription', 'discharge_summary', 'operation_note', 'referral_letter',
  'medical_certificate', 'vaccination_record', 'other',
] as const;

export const REFERRAL_URGENCIES = ['routine', 'urgent', 'emergency'] as const;
export const ACTOR_ROLES = ['doctor', 'patient', 'admin'] as const;

export const LIMITS = {
  symptoms: 30,
  examinationSystems: 20,
  diagnoses: 30,
  medications: 50,
  procedures: 30,
  labTests: 60,
  testResults: 100,
  documents: 30,
  allergies: 30,
  referrals: 10,
  revisions: 200,
} as const;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface VisitDetails {
  /** When the visit / event happened. */
  visitDate: Date;
  visitType: Values<typeof VISIT_TYPES>;
  checkedInAt?: Date;
  consultationStartedAt?: Date;
  consultationEndedAt?: Date;
  timezone: string;
}

export interface DoctorSnapshot {
  displayName: string;
  specialization?: string;
  registrationNumber?: string;
}

export interface FacilitySnapshot {
  name: string;
  city?: string;
  phone?: string;
}

export interface Symptom {
  _id?: Types.ObjectId;
  name: string;
  duration?: string;
  severity?: Values<typeof SYMPTOM_SEVERITIES>;
  since?: Date;
  notes?: string;
}

export interface Vitals {
  recordedAt: Date;
  temperatureC?: number;
  pulseBpm?: number;
  respiratoryRate?: number;
  systolicBp?: number;
  diastolicBp?: number;
  spo2?: number;
  heightCm?: number;
  weightKg?: number;
  /** Derived from height and weight. */
  bmi?: number;
  bloodSugarMgDl?: number;
  bloodSugarType?: Values<typeof BLOOD_SUGAR_TYPES>;
  painScore?: number;
  notes?: string;
}

export interface SystemExamination {
  _id?: Types.ObjectId;
  /** e.g. "Cardiovascular", "Respiratory". */
  system: string;
  findings: string;
}

export interface Examination {
  general?: string;
  systems: SystemExamination[];
  notes?: string;
}

export interface Diagnosis {
  _id?: Types.ObjectId;
  name: string;
  /** ICD-10 / ICD-11 code, e.g. "I10". */
  icdCode?: string;
  type: Values<typeof DIAGNOSIS_TYPES>;
  status: Values<typeof DIAGNOSIS_STATUSES>;
  severity?: Values<typeof DIAGNOSIS_SEVERITIES>;
  onsetDate?: Date;
  resolvedDate?: Date;
  notes?: string;
}

export interface Medication {
  _id?: Types.ObjectId;
  name: string;
  genericName?: string;
  form?: Values<typeof MEDICATION_FORMS>;
  /** e.g. "500 mg". */
  strength?: string;
  /** e.g. "1 tablet". */
  dose?: string;
  route?: Values<typeof MEDICATION_ROUTES>;
  /** e.g. "1-0-1", "twice a day". */
  frequency?: string;
  timing?: Values<typeof MEDICATION_TIMINGS>;
  durationDays?: number;
  startDate?: Date;
  endDate?: Date;
  status: Values<typeof MEDICATION_STATUSES>;
  /** For long-term medicines (BP, diabetes, thyroid). */
  isLongTerm: boolean;
  instructions?: string;
  stoppedReason?: string;
}

/** Operations, surgeries and other procedures. */
export interface Procedure {
  _id?: Types.ObjectId;
  name: string;
  type: Values<typeof PROCEDURE_TYPES>;
  status: Values<typeof PROCEDURE_STATUSES>;
  scheduledFor?: Date;
  performedAt?: Date;
  hospital?: string;
  surgeon?: string;
  anesthesia?: Values<typeof ANESTHESIA_TYPES>;
  bodySite?: string;
  outcome?: string;
  complications?: string;
  notes?: string;
}

export interface TestResult {
  _id?: Types.ObjectId;
  parameter: string;
  value: string;
  unit?: string;
  referenceRange?: string;
  flag?: Values<typeof RESULT_FLAGS>;
}

export interface LabTest {
  _id?: Types.ObjectId;
  testName: string;
  category: Values<typeof TEST_CATEGORIES>;
  status: Values<typeof TEST_STATUSES>;
  orderedAt?: Date;
  sampleCollectedAt?: Date;
  resultAt?: Date;
  labName?: string;
  results: TestResult[];
  /** Overall interpretation, e.g. "Mild anaemia". */
  impression?: string;
  notes?: string;
  /** The report file, uploaded separately. */
  report?: StoredAsset;
  reportUploadedAt?: Date;
}

export interface MedicalDocument {
  _id?: Types.ObjectId;
  title: string;
  type: Values<typeof DOCUMENT_TYPES>;
  file: StoredAsset;
  /** Date printed on the document (report date), if known. */
  documentDate?: Date;
  notes?: string;
  uploadedAt: Date;
  uploadedBy: Types.ObjectId;
  uploadedByRole: Values<typeof ACTOR_ROLES>;
}

export interface NotedAllergy {
  _id?: Types.ObjectId;
  allergen: string;
  reaction?: string;
  severity?: Values<typeof ALLERGY_SEVERITIES>;
}

export interface Referral {
  _id?: Types.ObjectId;
  toSpecialization: string;
  toDoctorName?: string;
  reason?: string;
  urgency: Values<typeof REFERRAL_URGENCIES>;
}

export interface Hospitalization {
  admittedAt: Date;
  dischargedAt?: Date;
  hospital?: string;
  ward?: string;
  reason?: string;
  dischargeSummary?: string;
}

export interface FollowUp {
  isRequired: boolean;
  date?: Date;
  notes?: string;
}

export interface Revision {
  revisedAt: Date;
  revisedBy: Types.ObjectId;
  revisedByRole: Values<typeof ACTOR_ROLES>;
  /** Fields that changed. */
  fields: string[];
  action: 'created' | 'updated' | 'document_added' | 'document_removed' | 'report_uploaded' | 'deleted' | 'restored';
  reason?: string;
}

export interface IPatientDiagnosis extends Document {
  recordNumber: string;
  patientId: Types.ObjectId;
  patientUserId: Types.ObjectId;

  source: Values<typeof RECORD_SOURCES>;
  recordType: Values<typeof RECORD_TYPES>;

  // The visit
  appointmentId?: Types.ObjectId;
  doctorId?: Types.ObjectId;
  doctorUserId?: Types.ObjectId;
  organizationId?: Types.ObjectId;
  doctorSnapshot?: DoctorSnapshot;
  facilitySnapshot?: FacilitySnapshot;
  visit: VisitDetails;

  // Findings
  chiefComplaint?: string;
  historyOfPresentIllness?: string;
  symptoms: Symptom[];
  vitals?: Vitals;
  examination?: Examination;
  diagnoses: Diagnosis[];
  allergiesNoted: NotedAllergy[];

  // Treatment
  medications: Medication[];
  procedures: Procedure[];
  labTests: LabTest[];
  documents: MedicalDocument[];
  hospitalization?: Hospitalization;

  // Plan
  advice?: string;
  dietAdvice?: string;
  referrals: Referral[];
  followUp?: FollowUp;
  /** Doctor-only clinical notes; hidden from the patient. */
  privateNotes?: string;

  // Deletion (patients delete softly; admins can restore or delete permanently)
  isDeleted: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
  deletedByRole?: Values<typeof ACTOR_ROLES>;

  revisions: Revision[];
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

const str = (maxlength: number, required = false) => ({ type: String, trim: true, maxlength, ...(required ? { required: true } : {}) });
const oneOf = <T extends readonly string[]>(values: T, required = false) => ({
  type: String, enum: values as unknown as string[], ...(required ? { required: true } : {}),
});
const num = (min: number, max: number) => ({ type: Number, min, max });
const ref = (model: string, required = false) => ({ type: Schema.Types.ObjectId, ref: model, ...(required ? { required: true } : {}) });
const sub = <T>(definition: Record<string, unknown>) => new Schema<T>(definition, { _id: true });
const embedded = <T>(definition: Record<string, unknown>) => new Schema<T>(definition, { _id: false });
const listOf = <T>(item: T, max: number) => ({
  type: [item],
  default: [],
  validate: { validator: (value: unknown[]) => value.length <= max, message: `At most ${max} entries are allowed` },
});

// ---------------------------------------------------------------------------
// Sub-schemas
// ---------------------------------------------------------------------------

const visitSchema = embedded<VisitDetails>({
  visitDate: { type: Date, required: true },
  visitType: { ...oneOf(VISIT_TYPES), default: 'opd' },
  checkedInAt: Date,
  consultationStartedAt: Date,
  consultationEndedAt: Date,
  timezone: { ...str(50), default: 'Asia/Kolkata' },
});

const doctorSnapshotSchema = embedded<DoctorSnapshot>({
  displayName: str(300, true),
  specialization: str(200),
  registrationNumber: str(50),
});

const facilitySnapshotSchema = embedded<FacilitySnapshot>({ name: str(200, true), city: str(100), phone: str(20) });

const symptomSchema = sub<Symptom>({
  name: str(200, true),
  duration: str(100),
  severity: oneOf(SYMPTOM_SEVERITIES),
  since: Date,
  notes: str(500),
});

const vitalsSchema = embedded<Vitals>({
  recordedAt: { type: Date, required: true },
  temperatureC: num(25, 45),
  pulseBpm: num(20, 250),
  respiratoryRate: num(4, 80),
  systolicBp: num(50, 300),
  diastolicBp: num(20, 200),
  spo2: num(30, 100),
  heightCm: num(20, 260),
  weightKg: num(0.5, 400),
  bmi: num(5, 100),
  bloodSugarMgDl: num(10, 1000),
  bloodSugarType: oneOf(BLOOD_SUGAR_TYPES),
  painScore: num(0, 10),
  notes: str(500),
});

const examinationSchema = embedded<Examination>({
  general: str(2000),
  systems: listOf(sub<SystemExamination>({ system: str(100, true), findings: str(2000, true) }), LIMITS.examinationSystems),
  notes: str(2000),
});

const diagnosisSchema = sub<Diagnosis>({
  name: str(300, true),
  icdCode: { ...str(20), uppercase: true },
  type: { ...oneOf(DIAGNOSIS_TYPES), default: 'provisional' },
  status: { ...oneOf(DIAGNOSIS_STATUSES), default: 'active' },
  severity: oneOf(DIAGNOSIS_SEVERITIES),
  onsetDate: Date,
  resolvedDate: Date,
  notes: str(1000),
});

const medicationSchema = sub<Medication>({
  name: str(200, true),
  genericName: str(200),
  form: oneOf(MEDICATION_FORMS),
  strength: str(100),
  dose: str(100),
  route: oneOf(MEDICATION_ROUTES),
  frequency: str(100),
  timing: oneOf(MEDICATION_TIMINGS),
  durationDays: num(1, 3650),
  startDate: Date,
  endDate: Date,
  status: { ...oneOf(MEDICATION_STATUSES), default: 'active' },
  isLongTerm: { type: Boolean, default: false },
  instructions: str(500),
  stoppedReason: str(500),
});

const procedureSchema = sub<Procedure>({
  name: str(300, true),
  type: { ...oneOf(PROCEDURE_TYPES), default: 'surgery' },
  status: { ...oneOf(PROCEDURE_STATUSES), default: 'completed' },
  scheduledFor: Date,
  performedAt: Date,
  hospital: str(200),
  surgeon: str(200),
  anesthesia: oneOf(ANESTHESIA_TYPES),
  bodySite: str(200),
  outcome: str(1000),
  complications: str(1000),
  notes: str(1000),
});

const testResultSchema = sub<TestResult>({
  parameter: str(200, true),
  value: str(100, true),
  unit: str(50),
  referenceRange: str(100),
  flag: oneOf(RESULT_FLAGS),
});

const labTestSchema = sub<LabTest>({
  testName: str(200, true),
  category: { ...oneOf(TEST_CATEGORIES), default: 'blood' },
  status: { ...oneOf(TEST_STATUSES), default: 'ordered' },
  orderedAt: Date,
  sampleCollectedAt: Date,
  resultAt: Date,
  labName: str(200),
  results: listOf(testResultSchema, LIMITS.testResults),
  impression: str(2000),
  notes: str(1000),
  report: { type: storedAssetSchema },
  reportUploadedAt: Date,
});

const documentSchema = sub<MedicalDocument>({
  title: str(200, true),
  type: { ...oneOf(DOCUMENT_TYPES), default: 'other' },
  file: { type: storedAssetSchema, required: true },
  documentDate: Date,
  notes: str(1000),
  uploadedAt: { type: Date, required: true },
  uploadedBy: ref('User', true),
  uploadedByRole: oneOf(ACTOR_ROLES, true),
});

const allergySchema = sub<NotedAllergy>({ allergen: str(200, true), reaction: str(300), severity: oneOf(ALLERGY_SEVERITIES) });

const referralSchema = sub<Referral>({
  toSpecialization: str(200, true),
  toDoctorName: str(200),
  reason: str(1000),
  urgency: { ...oneOf(REFERRAL_URGENCIES), default: 'routine' },
});

const hospitalizationSchema = embedded<Hospitalization>({
  admittedAt: { type: Date, required: true },
  dischargedAt: Date,
  hospital: str(200),
  ward: str(100),
  reason: str(1000),
  dischargeSummary: str(5000),
});

const followUpSchema = embedded<FollowUp>({ isRequired: { type: Boolean, default: false }, date: Date, notes: str(1000) });

const revisionSchema = sub<Revision>({
  revisedAt: { type: Date, required: true },
  revisedBy: ref('User', true),
  revisedByRole: oneOf(ACTOR_ROLES, true),
  fields: { type: [String], default: [] },
  action: { type: String, enum: ['created', 'updated', 'document_added', 'document_removed', 'report_uploaded', 'deleted', 'restored'], required: true },
  reason: str(500),
});

// ---------------------------------------------------------------------------
// Record
// ---------------------------------------------------------------------------

const PatientDiagnosisSchema = new Schema<IPatientDiagnosis>(
  {
    recordNumber: { type: String, required: true, trim: true, uppercase: true },
    patientId: ref('PatientProfile', true),
    patientUserId: ref('User', true),

    source: oneOf(RECORD_SOURCES, true),
    recordType: oneOf(RECORD_TYPES, true),

    appointmentId: ref('Appointment'),
    doctorId: ref('DoctorProfile'),
    doctorUserId: ref('User'),
    organizationId: ref('Organization'),
    doctorSnapshot: { type: doctorSnapshotSchema },
    facilitySnapshot: { type: facilitySnapshotSchema },
    visit: { type: visitSchema, required: true },

    chiefComplaint: str(1000),
    historyOfPresentIllness: str(5000),
    symptoms: listOf(symptomSchema, LIMITS.symptoms),
    vitals: { type: vitalsSchema },
    examination: { type: examinationSchema },
    diagnoses: listOf(diagnosisSchema, LIMITS.diagnoses),
    allergiesNoted: listOf(allergySchema, LIMITS.allergies),

    medications: listOf(medicationSchema, LIMITS.medications),
    procedures: listOf(procedureSchema, LIMITS.procedures),
    labTests: listOf(labTestSchema, LIMITS.labTests),
    documents: listOf(documentSchema, LIMITS.documents),
    hospitalization: { type: hospitalizationSchema },

    advice: str(3000),
    dietAdvice: str(2000),
    referrals: listOf(referralSchema, LIMITS.referrals),
    followUp: { type: followUpSchema },
    privateNotes: { ...str(5000), select: false },

    isDeleted: { type: Boolean, default: false },
    deletedAt: Date,
    deletedBy: ref('User'),
    deletedByRole: oneOf(ACTOR_ROLES),

    revisions: listOf(revisionSchema, LIMITS.revisions),
    createdBy: ref('User', true),
    updatedBy: ref('User', true),
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Derived values & rules
// ---------------------------------------------------------------------------

const after = (later?: Date, earlier?: Date) => !later || !earlier || later >= earlier;

PatientDiagnosisSchema.pre('validate', function () {
  // BMI from height and weight.
  if (this.vitals?.heightCm && this.vitals.weightKg) {
    const metres = this.vitals.heightCm / 100;
    this.vitals.bmi = Math.round((this.vitals.weightKg / (metres * metres)) * 10) / 10;
  }

  if (this.source === 'doctor') {
    if (this.recordType !== 'visit') this.invalidate('recordType', 'A doctor record is a visit record');
    if (!this.appointmentId) this.invalidate('appointmentId', 'A doctor record belongs to an appointment');
    if (!this.doctorId || !this.doctorUserId) this.invalidate('doctorId', 'A doctor record needs its doctor');
  }
  if (this.source === 'patient' && this.recordType === 'visit') {
    this.invalidate('recordType', 'Patients add self-reported or external records');
  }

  const v = this.visit;
  if (v) {
    if (!after(v.consultationStartedAt, v.checkedInAt)) this.invalidate('visit.consultationStartedAt', 'Consultation cannot start before check-in');
    if (!after(v.consultationEndedAt, v.consultationStartedAt)) this.invalidate('visit.consultationEndedAt', 'Consultation cannot end before it started');
  }
  if (this.vitals?.systolicBp && this.vitals.diastolicBp && this.vitals.diastolicBp >= this.vitals.systolicBp) {
    this.invalidate('vitals.diastolicBp', 'Diastolic pressure must be lower than systolic');
  }
  this.diagnoses.forEach((d, i) => {
    if (!after(d.resolvedDate, d.onsetDate)) this.invalidate(`diagnoses.${i}.resolvedDate`, 'Cannot resolve before onset');
    if (d.status === 'resolved' && !d.resolvedDate) d.resolvedDate = v?.visitDate;
  });
  this.medications.forEach((m, i) => {
    if (!after(m.endDate, m.startDate)) this.invalidate(`medications.${i}.endDate`, 'A medicine cannot end before it starts');
    if (m.startDate && m.durationDays && !m.endDate && !m.isLongTerm) {
      m.endDate = new Date(m.startDate.getTime() + m.durationDays * 86_400_000);
    }
  });
  this.procedures.forEach((p, i) => {
    if (p.status === 'completed' && !p.performedAt) this.invalidate(`procedures.${i}.performedAt`, 'When was it performed?');
  });
  this.labTests.forEach((t, i) => {
    if (!after(t.sampleCollectedAt, t.orderedAt)) this.invalidate(`labTests.${i}.sampleCollectedAt`, 'Sample cannot be collected before the order');
    if (!after(t.resultAt, t.sampleCollectedAt ?? t.orderedAt)) this.invalidate(`labTests.${i}.resultAt`, 'Result cannot come before the sample / order');
  });
  if (this.hospitalization && !after(this.hospitalization.dischargedAt, this.hospitalization.admittedAt)) {
    this.invalidate('hospitalization.dischargedAt', 'Discharge cannot be before admission');
  }
  if (this.isDeleted && !this.deletedAt) this.invalidate('deletedAt', 'Deletion time is required');
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

PatientDiagnosisSchema.index({ recordNumber: 1 }, { unique: true });
// One live record per visit: the doctor keeps updating it instead of creating duplicates.
PatientDiagnosisSchema.index(
  { appointmentId: 1 },
  { unique: true, partialFilterExpression: { appointmentId: { $exists: true }, isDeleted: false } },
);
// Patient history (newest first) and the history summary.
PatientDiagnosisSchema.index({ patientId: 1, isDeleted: 1, 'visit.visitDate': -1 });
PatientDiagnosisSchema.index({ patientUserId: 1, isDeleted: 1, 'visit.visitDate': -1 });
// Doctor: records they wrote.
PatientDiagnosisSchema.index({ doctorUserId: 1, 'visit.visitDate': -1 });
PatientDiagnosisSchema.index({ organizationId: 1, 'visit.visitDate': -1 });
PatientDiagnosisSchema.index({ 'diagnoses.icdCode': 1 });

export const PatientDiagnosis: Model<IPatientDiagnosis> =
  mongoose.models.PatientDiagnosis || mongoose.model<IPatientDiagnosis>('PatientDiagnosis', PatientDiagnosisSchema);
