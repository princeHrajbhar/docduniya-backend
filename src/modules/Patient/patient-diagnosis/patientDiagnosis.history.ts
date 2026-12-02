import type { Types } from 'mongoose';
import { PatientDiagnosis, type IPatientDiagnosis } from './patientDiagnosis.model.js';

/**
 * The patient's diagnosis history, built from every (non-deleted) record:
 *  - visits:             timeline of every visit / entry, newest first
 *  - conditions:         every diagnosis, with its LATEST status (a later "resolved" wins)
 *  - currentMedications: medicines still running (latest entry per medicine is active and not ended)
 *  - pastMedications:    medicines that were completed / stopped
 *  - surgeries:          operations / procedures already done, newest first
 *  - plannedProcedures:  advised or scheduled ones
 *  - labTests:           tests with results, newest first, abnormal results highlighted
 *  - allergies, latestVitals, hospitalizations
 */

const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

const dateOf = (...values: Array<Date | undefined | null>) => values.find((v) => v instanceof Date) ?? null;

function sourceOf(record: IPatientDiagnosis) {
  return {
    recordId: String(record._id),
    recordNumber: record.recordNumber,
    source: record.source,
    doctor: record.doctorSnapshot?.displayName ?? null,
    facility: record.facilitySnapshot?.name ?? null,
    visitDate: record.visit.visitDate,
  };
}

export async function buildPatientHistory(patientId: Types.ObjectId | string, now = new Date()) {
  // Newest first, so the first time a medicine / condition is seen is its latest state.
  const records = await PatientDiagnosis.find({ patientId, isDeleted: false }).sort({ 'visit.visitDate': -1, _id: -1 }).exec();

  const visits = records.map((r) => ({
    ...sourceOf(r),
    recordType: r.recordType,
    visitType: r.visit.visitType,
    consultationStartedAt: r.visit.consultationStartedAt ?? null,
    consultationEndedAt: r.visit.consultationEndedAt ?? null,
    chiefComplaint: r.chiefComplaint ?? null,
    diagnoses: r.diagnoses.map((d) => d.name),
    medicines: r.medications.length,
    tests: r.labTests.length,
    documents: r.documents.length,
  }));

  const conditions = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    for (const d of record.diagnoses) {
      const key = d.icdCode ? `icd:${d.icdCode}` : norm(d.name);
      const firstSeen = dateOf(d.onsetDate, record.visit.visitDate);
      const existing = conditions.get(key);
      if (existing) {
        // Older record: only pushes the first-recorded date back.
        if (firstSeen && (!existing.firstRecordedAt || firstSeen < (existing.firstRecordedAt as Date))) existing.firstRecordedAt = firstSeen;
        existing.timesRecorded = (existing.timesRecorded as number) + 1;
        continue;
      }
      conditions.set(key, {
        name: d.name,
        icdCode: d.icdCode ?? null,
        type: d.type,
        status: d.status,
        severity: d.severity ?? null,
        firstRecordedAt: firstSeen,
        lastRecordedAt: record.visit.visitDate,
        resolvedDate: d.resolvedDate ?? null,
        timesRecorded: 1,
        latest: sourceOf(record),
      });
    }
  }
  const allConditions = [...conditions.values()];

  const medicines = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    for (const m of record.medications) {
      const key = norm(m.genericName || m.name);
      if (medicines.has(key)) continue;
      const ended = m.endDate && m.endDate < now && !m.isLongTerm;
      medicines.set(key, {
        name: m.name,
        genericName: m.genericName ?? null,
        strength: m.strength ?? null,
        dose: m.dose ?? null,
        frequency: m.frequency ?? null,
        timing: m.timing ?? null,
        route: m.route ?? null,
        startDate: m.startDate ?? record.visit.visitDate,
        endDate: m.endDate ?? null,
        isLongTerm: m.isLongTerm,
        status: m.status === 'active' && ended ? 'completed' : m.status,
        instructions: m.instructions ?? null,
        prescribed: sourceOf(record),
      });
    }
  }
  const allMedicines = [...medicines.values()];

  const procedures = records
    .flatMap((r) => r.procedures.map((p) => ({
      name: p.name,
      type: p.type,
      status: p.status,
      performedAt: p.performedAt ?? null,
      scheduledFor: p.scheduledFor ?? null,
      hospital: p.hospital ?? r.facilitySnapshot?.name ?? null,
      surgeon: p.surgeon ?? null,
      anesthesia: p.anesthesia ?? null,
      outcome: p.outcome ?? null,
      complications: p.complications ?? null,
      recorded: sourceOf(r),
    })))
    .sort((a, b) => (dateOf(b.performedAt, b.scheduledFor, b.recorded.visitDate)?.getTime() ?? 0) - (dateOf(a.performedAt, a.scheduledFor, a.recorded.visitDate)?.getTime() ?? 0));

  const labTests = records
    .flatMap((r) => r.labTests.map((t) => ({
      testId: String(t._id),
      testName: t.testName,
      category: t.category,
      status: t.status,
      orderedAt: t.orderedAt ?? null,
      resultAt: t.resultAt ?? null,
      labName: t.labName ?? null,
      impression: t.impression ?? null,
      abnormalResults: t.results.filter((x) => x.flag && x.flag !== 'normal').map((x) => ({
        parameter: x.parameter, value: x.value, unit: x.unit ?? null, referenceRange: x.referenceRange ?? null, flag: x.flag,
      })),
      hasReport: Boolean(t.report?.storageKey),
      recorded: sourceOf(r),
    })))
    .sort((a, b) => (dateOf(b.resultAt, b.orderedAt, b.recorded.visitDate)?.getTime() ?? 0) - (dateOf(a.resultAt, a.orderedAt, a.recorded.visitDate)?.getTime() ?? 0));

  const allergies = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    for (const a of record.allergiesNoted) {
      if (!allergies.has(norm(a.allergen))) {
        allergies.set(norm(a.allergen), { allergen: a.allergen, reaction: a.reaction ?? null, severity: a.severity ?? null, recorded: sourceOf(record) });
      }
    }
  }

  const latestVitalsRecord = records
    .filter((r) => r.vitals?.recordedAt)
    .sort((a, b) => b.vitals!.recordedAt.getTime() - a.vitals!.recordedAt.getTime())[0];

  const hospitalizations = records
    .filter((r) => r.hospitalization)
    .map((r) => ({ ...r.toObject().hospitalization, recorded: sourceOf(r) }));

  return {
    patientId: String(patientId),
    generatedAt: now,
    totals: {
      records: records.length,
      visits: records.filter((r) => r.recordType === 'visit').length,
      documents: records.reduce((n, r) => n + r.documents.length, 0),
    },
    lastVisitAt: records[0]?.visit.visitDate ?? null,
    activeConditions: allConditions.filter((c) => ['active', 'chronic', 'recurring'].includes(c.status as string)),
    pastConditions: allConditions.filter((c) => ['resolved', 'ruled_out'].includes(c.status as string)),
    currentMedications: allMedicines.filter((m) => m.status === 'active'),
    pastMedications: allMedicines.filter((m) => m.status !== 'active'),
    /** Operations / procedures already done, newest first. */
    surgeries: procedures.filter((p) => p.status === 'completed'),
    /** Advised or scheduled, not done yet. */
    plannedProcedures: procedures.filter((p) => p.status === 'advised' || p.status === 'scheduled'),
    labTests,
    allergies: [...allergies.values()],
    latestVitals: latestVitalsRecord ? { ...latestVitalsRecord.toObject().vitals, recorded: sourceOf(latestVitalsRecord) } : null,
    hospitalizations,
    visits,
  };
}
