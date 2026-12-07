import { getAssetUrl, type StoredAsset } from '../../file-manager/index.js';
import type { IDoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import type { DirectoryClinic } from './doctorDirectory.service.js';

const ASSET_URL_TTL_SECONDS = 900;

/** What anyone on the internet may see about a doctor. Add fields here deliberately. */
export async function toPublicDoctor({ doctor, clinics }: { doctor: IDoctorProfile; clinics: DirectoryClinic[] }) {
  const photo = doctor.profilePhoto?.storageKey ? (doctor.toObject().profilePhoto as StoredAsset) : undefined;
  return {
    id: String(doctor._id),
    slug: doctor.slug ?? null,
    displayName: ['Dr.', doctor.firstName, doctor.middleName, doctor.lastName].filter(Boolean).join(' '),
    bio: doctor.bio ?? '',
    primarySpecialization: doctor.primarySpecialization,
    additionalSpecializations: doctor.additionalSpecializations ?? [],
    qualifications: (doctor.qualifications ?? []).map((q) => ({
      degree: q.degree,
      institution: q.institution,
      yearOfCompletion: q.yearOfCompletion,
    })),
    yearsOfExperience: doctor.practiceStartYear ? Math.max(new Date().getFullYear() - doctor.practiceStartYear, 0) : null,
    languagesSpoken: doctor.languagesSpoken ?? [],
    averageRating: doctor.ratingSummary?.averageRating ?? 0,
    totalReviews: doctor.ratingSummary?.totalReviews ?? 0,
    consultationModes: doctor.consultationModes ?? [],
    consultationFees: (doctor.consultationFees ?? []).map((f) => ({ mode: f.mode, amount: f.amount, currency: f.currency })),
    isAcceptingNewPatients: doctor.isAcceptingNewPatients,
    profilePhotoUrl: photo ? await getAssetUrl(photo, { expiresInSeconds: ASSET_URL_TTL_SECONDS }) : null,
    organizations: clinics,
    isBookable: clinics.length > 0 && doctor.isAcceptingNewPatients,
  };
}
