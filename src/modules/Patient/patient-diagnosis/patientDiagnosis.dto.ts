import { presentAssets } from '../../file-manager/index.js';
import type { IPatientDiagnosis } from './patientDiagnosis.model.js';
import type { Perspective } from './patientDiagnosis.types.js';

const ASSET_URL_TTL_SECONDS = 900;

/** What the caller may do with the record, so the app shows the right buttons. */
function actionsFor(record: IPatientDiagnosis, perspective: Perspective, viewerUserId: string) {
  const ownDoctorRecord = record.source === 'doctor' && String(record.doctorUserId) === viewerUserId;
  return {
    canEdit: perspective === 'admin' || (perspective === 'doctor' && ownDoctorRecord),
    canDelete: perspective === 'admin' || perspective === 'patient',
    canAddDocuments: perspective === 'admin' || (perspective === 'doctor' && ownDoctorRecord) || (perspective === 'patient' && record.source === 'patient'),
  };
}

/** Full record with signed links to report files. Doctor-only notes appear only when selected. */
export async function toDiagnosisResponse(record: IPatientDiagnosis, perspective: Perspective, viewerUserId: string) {
  const plain = JSON.parse(JSON.stringify(record.toObject())) as Record<string, unknown>;
  delete plain.__v;
  if (perspective !== 'admin') {
    for (const field of ['isDeleted', 'deletedAt', 'deletedBy', 'deletedByRole']) delete plain[field];
  }
  return {
    ...(await presentAssets(plain, { expiresInSeconds: ASSET_URL_TTL_SECONDS })),
    id: String(record._id),
    actions: actionsFor(record, perspective, viewerUserId),
  };
}

/** Compact row for timelines and lists. */
export function toDiagnosisSummary(record: IPatientDiagnosis, perspective: Perspective, viewerUserId: string) {
  return {
    id: String(record._id),
    recordNumber: record.recordNumber,
    recordType: record.recordType,
    source: record.source,
    visitDate: record.visit.visitDate,
    visitType: record.visit.visitType,
    consultationStartedAt: record.visit.consultationStartedAt ?? null,
    consultationEndedAt: record.visit.consultationEndedAt ?? null,
    doctor: record.doctorSnapshot?.displayName ?? null,
    facility: record.facilitySnapshot?.name ?? null,
    appointmentId: record.appointmentId ? String(record.appointmentId) : null,
    chiefComplaint: record.chiefComplaint ?? null,
    diagnoses: record.diagnoses.map((d) => ({ name: d.name, icdCode: d.icdCode ?? null, status: d.status })),
    counts: {
      medications: record.medications.length,
      procedures: record.procedures.length,
      labTests: record.labTests.length,
      documents: record.documents.length,
    },
    ...(perspective === 'admin' ? { isDeleted: record.isDeleted, deletedAt: record.deletedAt ?? null } : {}),
    lastUpdatedAt: record.updatedAt,
    actions: actionsFor(record, perspective, viewerUserId),
  };
}
