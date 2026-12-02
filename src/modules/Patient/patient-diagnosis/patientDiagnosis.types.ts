export type { Actor } from '../../doctor/doctor-profile/doctorProfile.types.js';
export { MAX_DOCUMENT_BYTES, UPLOAD_FIELD, UPLOAD_POLICIES } from '../../doctor/doctor-profile/doctorProfile.types.js';

/** Which side is acting: decides access and what may be changed. */
export type Perspective = 'patient' | 'doctor' | 'admin';

/**
 * A doctor may read a patient's diagnosis history only while they have (or had) a real
 * appointment with that patient in one of these statuses.
 */
export const CARE_RELATIONSHIP_STATUSES = ['confirmed', 'checked_in', 'in_progress', 'completed'] as const;

/** A doctor writes the visit record once the patient is in front of them. */
export const WRITABLE_APPOINTMENT_STATUSES = ['checked_in', 'in_progress', 'completed'] as const;

/** Appointment consultation mode -> visit type of the record. */
export const VISIT_TYPE_BY_MODE: Record<string, 'opd' | 'teleconsultation' | 'home_visit'> = {
  in_person: 'opd',
  video: 'teleconsultation',
  audio: 'teleconsultation',
  chat: 'teleconsultation',
  home_visit: 'home_visit',
};

/** Clinical sections a record can contain (shared by every writer). */
export const CLINICAL_FIELDS = [
  'chiefComplaint', 'historyOfPresentIllness', 'symptoms', 'vitals', 'examination', 'diagnoses', 'allergiesNoted',
  'medications', 'procedures', 'labTests', 'hospitalization', 'advice', 'dietAdvice', 'referrals', 'followUp',
] as const;
