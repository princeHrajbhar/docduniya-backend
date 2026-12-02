import type { Types } from 'mongoose';

export type { DoctorRatingSummary } from '../doctor-profile/doctorProfile.model.js';

/** The signed-in account acting on reviews. */
export interface ReviewActor {
  userId: string;
  role: string;
}

/** Fields populated from the patient profile when showing who wrote a review. */
export interface PopulatedPatient {
  _id: Types.ObjectId;
  firstName?: string;
  lastName?: string;
}

/** Fields populated from the reviewed doctor's profile. */
export interface PopulatedDoctor {
  _id: Types.ObjectId;
  salutation?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  primarySpecialization?: string;
  doctorCode?: string;
  slug?: string;
}

export const PATIENT_NAME_FIELDS = 'firstName lastName';
export const DOCTOR_NAME_FIELDS = 'salutation firstName middleName lastName primarySpecialization doctorCode slug';
