import crypto from 'node:crypto';
import mongoose, { type FilterQuery, type Types } from 'mongoose';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { deleteAsset, deleteAssets, uploadAsset, type StoredAsset } from '../../file-manager/index.js';
import { Appointment } from '../../doctor/appointment/appointment.model.js';
import { PatientProfile } from '../patient-profile/patientProfile.model.js';
import { LIMITS, PatientDiagnosis, type IPatientDiagnosis, type Revision } from './patientDiagnosis.model.js';
import { buildPatientHistory } from './patientDiagnosis.history.js';
import {
  CARE_RELATIONSHIP_STATUSES,
  CLINICAL_FIELDS,
  UPLOAD_POLICIES,
  VISIT_TYPE_BY_MODE,
  WRITABLE_APPOINTMENT_STATUSES,
  type Actor,
  type Perspective,
} from './patientDiagnosis.types.js';
import type {
  AdminCreateInput,
  AdminUpdateInput,
  DoctorCreateInput,
  DoctorUpdateInput,
  DocumentMeta,
  PatientCreateInput,
  RecordListQuery,
} from './patientDiagnosis.validation.js';

type Subdoc = mongoose.Types.Subdocument & Record<string, unknown>;

const RECORD_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CREATE_ATTEMPTS = 5;
/** Hidden doctor notes are read by doctors and admins only. */
const SELECT_BY_PERSPECTIVE: Record<Perspective, string> = { patient: '', doctor: '+privateNotes', admin: '+privateNotes' };

export class PatientDiagnosisService {
  // =========================================================================
  // Access
  // =========================================================================

  /**
   * A doctor sees a patient's history only if that patient booked an appointment with them
   * (confirmed, in progress or completed). No appointment, no access.
   */
  async assertDoctorCanSeePatient(doctorUserId: string, patientId: Types.ObjectId | string): Promise<void> {
    const booked = await Appointment.exists({ doctorUserId, patientId, status: { $in: CARE_RELATIONSHIP_STATUSES } });
    if (!booked) {
      throw new AppError('You can only see the records of patients who booked an appointment with you', 403, ErrorCode.FORBIDDEN);
    }
  }

  /** One record, if the caller may see it. Otherwise "not found" (or 403 for doctors without a booking). */
  async resolve(perspective: Perspective, actor: Actor, id: string): Promise<IPatientDiagnosis> {
    const record = await PatientDiagnosis.findById(id).select(SELECT_BY_PERSPECTIVE[perspective]);
    const notFound = () => new AppError('Diagnosis record not found', 404, ErrorCode.BAD_REQUEST);
    if (!record) throw notFound();
    if (perspective === 'admin') return record;
    if (record.isDeleted) throw notFound();
    if (perspective === 'patient') {
      if (String(record.patientUserId) !== actor.userId) throw notFound();
      return record;
    }
    await this.assertDoctorCanSeePatient(actor.userId, record.patientId);
    return record;
  }

  async list(perspective: Perspective, actor: Actor, query: RecordListQuery, patientId?: string) {
    const and: FilterQuery<IPatientDiagnosis>[] = [];
    if (perspective === 'patient') and.push({ patientUserId: actor.userId, isDeleted: false });
    if (perspective === 'doctor') {
      await this.assertDoctorCanSeePatient(actor.userId, patientId!);
      and.push({ patientId, isDeleted: false });
    }
    if (perspective === 'admin') {
      if (query.patientId) and.push({ patientId: query.patientId });
      if (query.onlyDeleted) and.push({ isDeleted: true });
      else if (!query.includeDeleted) and.push({ isDeleted: false });
    }
    if (query.recordType) and.push({ recordType: query.recordType });
    if (query.doctorId) and.push({ doctorId: query.doctorId });
    if (query.from) and.push({ 'visit.visitDate': { $gte: query.from } });
    if (query.to) and.push({ 'visit.visitDate': { $lte: query.to } });
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      and.push({
        $or: [
          { recordNumber: search }, { chiefComplaint: search }, { 'diagnoses.name': search }, { 'diagnoses.icdCode': search },
          { 'medications.name': search }, { 'medications.genericName': search }, { 'procedures.name': search },
          { 'labTests.testName': search }, { 'symptoms.name': search },
        ],
      });
    }
    const filter = { $and: and.length ? and : [{}] };
    const [records, total] = await Promise.all([
      PatientDiagnosis.find(filter)
        .sort({ 'visit.visitDate': -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      PatientDiagnosis.countDocuments(filter),
    ]);
    return { records, total };
  }

  /** The summarised history (conditions, running medicines, surgeries, tests, visits). */
  async history(perspective: Perspective, actor: Actor, patientId?: string) {
    let id = patientId;
    if (perspective === 'patient') {
      const patient = await PatientProfile.findOne({ userId: actor.userId }).select('_id').lean();
      if (!patient) throw new AppError('Create your patient profile first', 400, ErrorCode.BAD_REQUEST);
      id = String(patient._id);
    } else if (perspective === 'doctor') {
      await this.assertDoctorCanSeePatient(actor.userId, id!);
    } else if (!(await PatientProfile.exists({ _id: id }))) {
      throw new AppError('Patient not found', 404, ErrorCode.BAD_REQUEST);
    }
    return buildPatientHistory(id!);
  }

  // =========================================================================
  // Create
  // =========================================================================

  /** The doctor writes the record of a visit (one per appointment). */
  async createByDoctor(actor: Actor, input: DoctorCreateInput): Promise<IPatientDiagnosis> {
    const appointment = await Appointment.findById(input.appointmentId);
    if (!appointment || String(appointment.doctorUserId) !== actor.userId) {
      throw new AppError('Appointment not found', 404, ErrorCode.BAD_REQUEST);
    }
    if (!(WRITABLE_APPOINTMENT_STATUSES as readonly string[]).includes(appointment.status)) {
      throw new AppError(
        `This appointment is ${appointment.status}. The diagnosis is written once the patient is checked in / the consultation has started.`,
        400,
        ErrorCode.BAD_REQUEST,
      );
    }
    const existing = await PatientDiagnosis.findOne({ appointmentId: appointment._id, isDeleted: false }).select('_id').lean();
    if (existing) throw alreadyRecorded(String(existing._id));

    const { appointmentId: _a, visitType, privateNotes, ...clinical } = input;
    const visitDate = appointment.consultationStartedAt ?? appointment.checkedInAt ?? appointment.scheduledStart;
    const now = new Date();
    return this.create(
      {
        patientId: appointment.patientId,
        patientUserId: appointment.patientUserId,
        source: 'doctor',
        recordType: 'visit',
        appointmentId: appointment._id,
        doctorId: appointment.doctorId,
        doctorUserId: appointment.doctorUserId,
        organizationId: appointment.organizationId,
        doctorSnapshot: {
          displayName: appointment.doctorSnapshot.displayName,
          specialization: appointment.doctorSnapshot.primarySpecialization,
          registrationNumber: appointment.doctorSnapshot.registrationNumber,
        },
        ...(appointment.locationSnapshot?.name
          ? { facilitySnapshot: { name: appointment.locationSnapshot.name, city: appointment.locationSnapshot.address?.city, phone: appointment.locationSnapshot.phone } }
          : {}),
        visit: {
          visitDate,
          visitType: visitType ?? (appointment.appointmentType === 'follow_up' ? 'follow_up' : VISIT_TYPE_BY_MODE[appointment.consultationMode] ?? 'opd'),
          checkedInAt: appointment.checkedInAt,
          consultationStartedAt: appointment.consultationStartedAt,
          consultationEndedAt: appointment.consultationEndedAt,
          timezone: appointment.timezone,
        },
        ...withDefaults(clinical, visitDate, now),
        ...(privateNotes ? { privateNotes } : {}),
      },
      actor,
      'doctor',
    );
  }

  /** The patient adds their own record (past illness, another hospital's reports, ...). */
  async createByPatient(actor: Actor, input: PatientCreateInput): Promise<IPatientDiagnosis> {
    const patient = await PatientProfile.findOne({ userId: actor.userId }).select('_id userId').lean();
    if (!patient) throw new AppError('Create your patient profile first', 400, ErrorCode.BAD_REQUEST);
    return this.create(originRecord(patient, 'patient', input), actor, 'patient');
  }

  async createByAdmin(actor: Actor, input: AdminCreateInput): Promise<IPatientDiagnosis> {
    const { patientId, ...rest } = input;
    const patient = await PatientProfile.findById(patientId).select('_id userId').lean();
    if (!patient) throw new AppError('Patient not found', 404, ErrorCode.BAD_REQUEST);
    return this.create(originRecord(patient, 'admin', rest), actor, 'admin');
  }

  // =========================================================================
  // Update (every change is recorded with who and when)
  // =========================================================================

  async updateByDoctor(record: IPatientDiagnosis, actor: Actor, input: DoctorUpdateInput): Promise<IPatientDiagnosis> {
    assertDoctorAuthor(record, actor);
    const { revisionReason, visitType, ...changes } = input;
    const detached: StoredAsset[] = [];
    if (visitType) record.set('visit.visitType', visitType);
    applyChanges(record, changes, detached, new Date());
    await syncVisitTimes(record); // the consultation may have ended since the record was written
    return this.saveRevision(record, actor, 'doctor', [...Object.keys(changes), ...(visitType ? ['visitType'] : [])], revisionReason, detached);
  }

  async updateByAdmin(record: IPatientDiagnosis, actor: Actor, input: AdminUpdateInput): Promise<IPatientDiagnosis> {
    const { revisionReason, visitDate, visitType, facility, doctorName, ...changes } = input;
    const detached: StoredAsset[] = [];
    const fields = Object.keys(changes);
    if (visitDate) { record.set('visit.visitDate', visitDate); fields.push('visitDate'); }
    if (visitType) { record.set('visit.visitType', visitType); fields.push('visitType'); }
    if (facility !== undefined) { record.set('facilitySnapshot', facility ?? undefined); fields.push('facility'); }
    if (doctorName !== undefined && record.source !== 'doctor') {
      record.set('doctorSnapshot', doctorName ? { displayName: doctorName } : undefined);
      fields.push('doctorName');
    }
    applyChanges(record, changes, detached, new Date());
    return this.saveRevision(record, actor, 'admin', fields, revisionReason, detached);
  }

  // =========================================================================
  // Delete
  // =========================================================================

  /** Patient "delete": hidden from the patient and doctors, kept for admins (medical record retention). */
  async softDelete(record: IPatientDiagnosis, actor: Actor, role: 'patient' | 'admin'): Promise<void> {
    if (record.isDeleted) throw new AppError('This record is already deleted', 409, ErrorCode.DUPLICATE_ENTRY);
    const now = new Date();
    record.isDeleted = true;
    record.deletedAt = now;
    record.set('deletedBy', actor.userId);
    record.deletedByRole = role;
    await this.saveRevision(record, actor, role, [], undefined, [], 'deleted');
    logger.info({ actorUserId: actor.userId, recordId: record._id, role }, 'Diagnosis record deleted (soft)');
  }

  async restore(record: IPatientDiagnosis, actor: Actor): Promise<IPatientDiagnosis> {
    if (!record.isDeleted) throw new AppError('This record is not deleted', 409, ErrorCode.DUPLICATE_ENTRY);
    if (record.appointmentId) {
      const live = await PatientDiagnosis.findOne({ appointmentId: record.appointmentId, isDeleted: false, _id: { $ne: record._id } }).select('_id').lean();
      if (live) throw alreadyRecorded(String(live._id));
    }
    record.isDeleted = false;
    for (const field of ['deletedAt', 'deletedBy', 'deletedByRole']) record.set(field, undefined);
    return this.saveRevision(record, actor, 'admin', [], undefined, [], 'restored');
  }

  /** Admin: removes the record and its files for good. */
  async hardDelete(record: IPatientDiagnosis, actor: Actor): Promise<void> {
    const assets = assetsOf(record);
    await PatientDiagnosis.deleteOne({ _id: record._id });
    await removeFiles(record, assets);
    logger.info({ actorUserId: actor.userId, recordId: record._id }, 'Diagnosis record permanently deleted');
  }

  // =========================================================================
  // Reports & documents
  // =========================================================================

  async addDocument(record: IPatientDiagnosis, perspective: Perspective, actor: Actor, file: Express.Multer.File, meta: DocumentMeta) {
    assertCanEditFiles(record, perspective, actor);
    assertFileAllowed(file);
    if (record.documents.length >= LIMITS.documents) {
      throw new AppError(`A record can have at most ${LIMITS.documents} documents`, 400, ErrorCode.BAD_REQUEST);
    }
    const asset = await uploadFor(record, file, 'document');
    const now = new Date();
    try {
      record.documents.push({ ...meta, file: asset, uploadedAt: now, uploadedBy: new mongoose.Types.ObjectId(actor.userId), uploadedByRole: perspective });
      return await this.saveRevision(record, actor, perspective, ['documents'], meta.title, [], 'document_added');
    } catch (error) {
      await deleteAsset(asset).catch(() => undefined);
      throw error;
    }
  }

  async removeDocument(record: IPatientDiagnosis, perspective: Perspective, actor: Actor, documentId: string) {
    assertCanEditFiles(record, perspective, actor);
    const document = (record.get('documents') as mongoose.Types.DocumentArray<Subdoc>).id(documentId);
    if (!document) throw new AppError('Document not found', 404, ErrorCode.BAD_REQUEST);
    if (perspective === 'doctor' && String(document.get('uploadedBy')) !== actor.userId) {
      throw new AppError('You can only remove documents you uploaded', 403, ErrorCode.FORBIDDEN);
    }
    const file = assetOf(document.get('file'));
    const title = String(document.get('title'));
    document.deleteOne();
    return this.saveRevision(record, actor, perspective, ['documents'], title, file ? [file] : [], 'document_removed');
  }

  /** Attach the report file of one lab test (replaces an earlier one). */
  async setLabReport(record: IPatientDiagnosis, perspective: Perspective, actor: Actor, itemId: string, file: Express.Multer.File) {
    assertCanEditFiles(record, perspective, actor);
    assertFileAllowed(file);
    const test = (record.get('labTests') as mongoose.Types.DocumentArray<Subdoc>).id(itemId);
    if (!test) throw new AppError('Lab test not found', 404, ErrorCode.BAD_REQUEST);
    const previous = assetOf(test.get('report'));
    const asset = await uploadFor(record, file, 'lab-report');
    try {
      const now = new Date();
      test.set('report', asset);
      test.set('reportUploadedAt', now);
      if (test.get('status') !== 'completed' && test.get('status') !== 'cancelled') test.set('status', 'completed');
      if (!test.get('resultAt')) test.set('resultAt', now);
      return await this.saveRevision(record, actor, perspective, ['labTests'], String(test.get('testName')), previous ? [previous] : [], 'report_uploaded');
    } catch (error) {
      await deleteAsset(asset).catch(() => undefined);
      throw error;
    }
  }

  // =========================================================================
  // Internals
  // =========================================================================

  private async create(fields: Record<string, unknown>, actor: Actor, role: Perspective): Promise<IPatientDiagnosis> {
    const now = new Date();
    const contentFields = Object.keys(fields).filter((k) => (CLINICAL_FIELDS as readonly string[]).includes(k));
    for (let attempt = 1; attempt <= CREATE_ATTEMPTS; attempt += 1) {
      try {
        const record = await PatientDiagnosis.create({
          ...fields,
          recordNumber: generateRecordNumber(),
          revisions: [{ revisedAt: now, revisedBy: actor.userId, revisedByRole: role, fields: contentFields, action: 'created' }],
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
        logger.info({ actorUserId: actor.userId, recordId: record._id, role }, 'Diagnosis record created');
        return (await PatientDiagnosis.findById(record._id).select(SELECT_BY_PERSPECTIVE[role]))!;
      } catch (error) {
        const keys = duplicateKeys(error);
        if (keys?.includes('recordNumber') && attempt < CREATE_ATTEMPTS) continue;
        if (keys?.includes('appointmentId')) {
          const live = await PatientDiagnosis.findOne({ appointmentId: fields.appointmentId, isDeleted: false }).select('_id').lean();
          throw alreadyRecorded(live ? String(live._id) : undefined);
        }
        throw error;
      }
    }
    throw new AppError('Could not allocate a record number, please retry', 500, ErrorCode.INTERNAL);
  }

  /** Saves with a revision entry (who, when, what) and removes files that are no longer referenced. */
  private async saveRevision(
    record: IPatientDiagnosis,
    actor: Actor,
    role: Perspective,
    fields: string[],
    reason: string | undefined,
    detached: StoredAsset[],
    action: Revision['action'] = 'updated',
  ): Promise<IPatientDiagnosis> {
    if (record.revisions.length >= LIMITS.revisions) record.revisions.shift();
    record.revisions.push({
      revisedAt: new Date(),
      revisedBy: new mongoose.Types.ObjectId(actor.userId),
      revisedByRole: role,
      fields,
      action,
      ...(reason ? { reason: reason.slice(0, 500) } : {}),
    });
    record.set('updatedBy', actor.userId);
    try {
      await record.save();
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) {
        throw new AppError('This record was changed by someone else. Reload it and try again.', 409, ErrorCode.BOOKING_CONFLICT);
      }
      throw error;
    }
    await removeFiles(record, detached);
    return record;
  }
}

/** Removes every diagnosis record (and file) of a patient. Called when the patient profile is deleted. */
export async function deleteDiagnosesForPatient(patientId: Types.ObjectId | string): Promise<void> {
  const records = await PatientDiagnosis.find({ patientId });
  if (!records.length) return;
  await PatientDiagnosis.deleteMany({ patientId });
  await deleteAssets(records.flatMap(assetsOf)).catch((error) =>
    logger.error({ error, patientId }, 'Diagnosis records deleted but some files could not be removed'),
  );
}

// ===========================================================================
// Rules
// ===========================================================================

/** Doctors only change records they wrote themselves. */
function assertDoctorAuthor(record: IPatientDiagnosis, actor: Actor): void {
  if (record.source !== 'doctor' || String(record.doctorUserId) !== actor.userId) {
    throw new AppError('You can only update diagnosis records you wrote', 403, ErrorCode.FORBIDDEN);
  }
}

/** Files: doctor on own records, patient on own (self-added) records, admin anywhere. */
function assertCanEditFiles(record: IPatientDiagnosis, perspective: Perspective, actor: Actor): void {
  if (perspective === 'admin') return;
  if (perspective === 'doctor') return assertDoctorAuthor(record, actor);
  if (record.source !== 'patient') {
    throw new AppError("You can add reports only to records you created. Ask your doctor to update their visit record.", 403, ErrorCode.FORBIDDEN);
  }
}

function alreadyRecorded(recordId?: string): AppError {
  const error = new AppError('This visit already has a diagnosis record. Update it instead.', 409, ErrorCode.DUPLICATE_ENTRY);
  if (recordId) error.details = { recordId };
  return error;
}

// ===========================================================================
// Update helpers
// ===========================================================================

/** Record of a patient- or admin-entered (non-platform) event. */
function originRecord(
  patient: { _id: unknown; userId: unknown },
  source: 'patient' | 'admin',
  input: Omit<PatientCreateInput, never> & { privateNotes?: string },
) {
  const { recordType, visitDate, visitType, facility, doctorName, privateNotes, ...clinical } = input;
  return {
    patientId: patient._id,
    patientUserId: patient.userId,
    source,
    recordType,
    visit: { visitDate, visitType },
    ...(facility ? { facilitySnapshot: facility } : {}),
    ...(doctorName ? { doctorSnapshot: { displayName: doctorName } } : {}),
    ...withDefaults(clinical, visitDate, new Date()),
    ...(privateNotes && source === 'admin' ? { privateNotes } : {}),
  };
}

/** Sensible timestamps when the writer left them out. */
function withDefaults(clinical: Record<string, any>, visitDate: Date, now: Date) {
  const out: Record<string, any> = { ...clinical };
  if (out.vitals && !out.vitals.recordedAt) out.vitals = { ...out.vitals, recordedAt: now < visitDate ? visitDate : now };
  if (out.medications) out.medications = out.medications.map((m: any) => ({ ...m, startDate: m.startDate ?? visitDate }));
  if (out.labTests) out.labTests = out.labTests.map((t: any) => ({ ...t, orderedAt: t.orderedAt ?? visitDate }));
  return out;
}

/** Section-by-section replace; `null` clears. Lab tests sent back with their `_id` keep their report file. */
function applyChanges(record: IPatientDiagnosis, changes: Record<string, unknown>, detached: StoredAsset[], now: Date): void {
  const visitDate = record.visit.visitDate;
  const withTimes = withDefaults(changes as Record<string, any>, visitDate, now);
  for (const [field, value] of Object.entries(withTimes)) {
    if (value === undefined) continue;
    if (field === 'labTests') {
      mergeLabTests(record, (value ?? []) as Array<Record<string, unknown>>, detached);
    } else if (value === null) {
      record.set(field, Array.isArray(record.get(field)) ? [] : undefined);
    } else {
      record.set(field, value);
    }
  }
}

function mergeLabTests(record: IPatientDiagnosis, incoming: Array<Record<string, unknown>>, detached: StoredAsset[]): void {
  const existing = (record.get('labTests') as Subdoc[]).map((t) => t.toObject() as Record<string, unknown>);
  const byId = new Map(existing.map((t) => [String(t._id), t]));
  const kept = new Set<string>();
  const merged = incoming.map((entry) => {
    const { _id, ...fields } = entry;
    if (!_id) return fields;
    const previous = byId.get(String(_id));
    if (!previous) throw new AppError(`Unknown lab test id ${String(_id)}`, 400, ErrorCode.VALIDATION_ERROR);
    kept.add(String(_id));
    return {
      _id: String(_id),
      ...fields,
      ...(previous.report ? { report: previous.report, reportUploadedAt: previous.reportUploadedAt } : {}),
    };
  });
  for (const entry of existing) {
    if (kept.has(String(entry._id))) continue;
    const report = assetOf(entry.report);
    if (report) detached.push(report);
  }
  record.set('labTests', merged);
}

/** Copies the latest check-in / consultation times from the appointment. */
async function syncVisitTimes(record: IPatientDiagnosis): Promise<void> {
  if (!record.appointmentId) return;
  const appointment = await Appointment.findById(record.appointmentId).select('checkedInAt consultationStartedAt consultationEndedAt').lean();
  if (!appointment) return;
  for (const field of ['checkedInAt', 'consultationStartedAt', 'consultationEndedAt'] as const) {
    if (appointment[field]) record.set(`visit.${field}`, appointment[field]);
  }
}

// ===========================================================================
// Files
// ===========================================================================

function assertFileAllowed(file: Express.Multer.File): void {
  const policy = UPLOAD_POLICIES.document;
  if (!(policy.mimeTypes as readonly string[]).includes(file.mimetype)) {
    throw new AppError('Only image or PDF files are allowed', 400, ErrorCode.VALIDATION_ERROR);
  }
  if (file.size > policy.maxBytes) {
    throw new AppError(`File is too large (max ${policy.maxBytes / (1024 * 1024)} MB)`, 400, ErrorCode.VALIDATION_ERROR);
  }
}

function uploadFor(record: IPatientDiagnosis, file: Express.Multer.File, purpose: string): Promise<StoredAsset> {
  return uploadAsset({
    file,
    folder: `patients/${String(record.patientId)}/diagnosis/${String(record._id)}`,
    visibility: 'private',
    filename: `${record.recordNumber.toLowerCase()}-${purpose}`,
  });
}

function assetOf(value: unknown): StoredAsset | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const plain = typeof (value as { toObject?: unknown }).toObject === 'function'
    ? (value as { toObject(): unknown }).toObject()
    : value;
  return (plain as StoredAsset).storageKey ? (plain as StoredAsset) : undefined;
}

function assetsOf(record: IPatientDiagnosis): StoredAsset[] {
  const plain = record.toObject() as Record<string, any>;
  return [
    ...(plain.documents ?? []).map((d: any) => d.file),
    ...(plain.labTests ?? []).map((t: any) => t.report),
  ].map(assetOf).filter((a): a is StoredAsset => Boolean(a));
}

async function removeFiles(record: IPatientDiagnosis, assets: StoredAsset[]): Promise<void> {
  if (!assets.length) return;
  await deleteAssets(assets).catch((error) =>
    logger.error({ error, recordId: record._id }, 'Removed diagnosis files could not be deleted from storage'),
  );
}

// ===========================================================================
// Misc
// ===========================================================================

function generateRecordNumber(): string {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (const byte of bytes) code += RECORD_CODE_ALPHABET[byte % RECORD_CODE_ALPHABET.length];
  return `DX${code}`;
}

function duplicateKeys(error: unknown): string[] | undefined {
  if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 11000) return undefined;
  return Object.keys((error as { keyPattern?: Record<string, unknown> }).keyPattern ?? {});
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
