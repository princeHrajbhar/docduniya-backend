import { getAssetUrl, presentAssets, type StoredAsset } from '../../file-manager/index.js';
import type { IDoctorProfile } from './doctorProfile.model.js';

const ASSET_URL_TTL_SECONDS = 900;

/** Fields that count towards the profile-completion percentage. */
const COMPLETION_CHECKS: Array<[string, (p: IDoctorProfile) => boolean]> = [
  ['profilePhoto', (p) => Boolean(p.profilePhoto?.storageKey)],
  ['lastName', (p) => Boolean(p.lastName)],
  ['dateOfBirth', (p) => Boolean(p.dateOfBirth)],
  ['bio', (p) => Boolean(p.bio)],
  ['email', (p) => Boolean(p.email)],
  ['languagesSpoken', (p) => p.languagesSpoken.length > 0],
  ['registrations', (p) => p.registrations.length > 0],
  ['registrationCertificate', (p) => p.registrations.some((r) => Boolean(r.certificate?.storageKey))],
  ['qualifications', (p) => p.qualifications.length > 0],
  ['qualificationCertificate', (p) => p.qualifications.some((q) => Boolean(q.certificate?.storageKey))],
  ['practiceStartYear', (p) => p.practiceStartYear != null],
  ['practiceLocations', (p) => p.practiceLocations.length > 0],
  ['weeklySchedule', (p) => p.practiceLocations.some((l) => l.weeklySchedule.length > 0)],
  ['consultationFees', (p) => p.consultationFees.length > 0],
  ['signature', (p) => Boolean(p.signature?.storageKey)],
  ['agreements', (p) => Boolean(p.agreements?.termsAcceptedAt && p.agreements?.privacyPolicyAcceptedAt)],
];

export function fullNameOf(profile: Pick<IDoctorProfile, 'firstName' | 'middleName' | 'lastName'>): string {
  return [profile.firstName, profile.middleName, profile.lastName].filter(Boolean).join(' ');
}

function displayNameOf(profile: IDoctorProfile): string {
  const title = profile.salutation ? `${profile.salutation.charAt(0).toUpperCase()}${profile.salutation.slice(1)}.` : '';
  return [title, fullNameOf(profile)].filter(Boolean).join(' ');
}

function yearsOfExperience(practiceStartYear?: number): number | null {
  return practiceStartYear ? Math.max(new Date().getFullYear() - practiceStartYear, 0) : null;
}

function maskAccountNumber(value?: string): string | undefined {
  return value ? `${'X'.repeat(Math.max(value.length - 4, 0))}${value.slice(-4)}` : undefined;
}

function primaryLocation(profile: IDoctorProfile) {
  return profile.practiceLocations.find((l) => l.isPrimary) ?? profile.practiceLocations[0];
}

/** Full profile, returned to the owning doctor and to admins. */
export async function toDoctorProfileResponse(profile: IDoctorProfile) {
  // JSON round-trip turns ObjectIds/Dates into plain values before asset URLs are attached.
  const plain = JSON.parse(JSON.stringify(profile.toObject({ flattenMaps: true }))) as Record<string, unknown>;
  delete plain.__v;

  const payout = plain.payoutDetails as Record<string, unknown> | undefined;
  if (payout) {
    const masked = maskAccountNumber(profile.payoutDetails?.accountNumber);
    delete payout.accountNumber;
    if (masked) payout.accountNumberMasked = masked;
  }

  const missing = COMPLETION_CHECKS.filter(([, check]) => !check(profile)).map(([field]) => field);

  return {
    ...(await presentAssets(plain, { expiresInSeconds: ASSET_URL_TTL_SECONDS })),
    id: String(profile._id),
    fullName: fullNameOf(profile),
    displayName: displayNameOf(profile),
    yearsOfExperience: yearsOfExperience(profile.practiceStartYear),
    profileCompletion: {
      percentage: Math.round(((COMPLETION_CHECKS.length - missing.length) / COMPLETION_CHECKS.length) * 100),
      missingFields: missing,
    },
  };
}

/** Compact row for admin lists. */
export async function toDoctorProfileSummary(profile: IDoctorProfile) {
  const location = primaryLocation(profile);
  const photo = profile.profilePhoto?.storageKey ? (profile.toObject().profilePhoto as StoredAsset) : undefined;
  const user = profile.userId as unknown as { _id?: unknown; email?: string; isActive?: boolean };

  return {
    id: String(profile._id),
    doctorCode: profile.doctorCode,
    slug: profile.slug ?? null,
    user: user?._id ? { id: String(user._id), email: user.email, isActive: user.isActive } : { id: String(profile.userId) },
    displayName: displayNameOf(profile),
    gender: profile.gender,
    phone: profile.phone,
    primarySpecialization: profile.primarySpecialization,
    systemOfMedicine: profile.systemOfMedicine,
    yearsOfExperience: yearsOfExperience(profile.practiceStartYear),
    city: location?.address?.city ?? profile.address?.city ?? null,
    consultationModes: profile.consultationModes,
    averageRating: profile.ratingSummary?.averageRating ?? 0,
    totalReviews: profile.ratingSummary?.totalReviews ?? 0,
    profilePhotoUrl: photo ? await getAssetUrl(photo, { expiresInSeconds: ASSET_URL_TTL_SECONDS }) : null,
    verificationStatus: profile.verificationStatus,
    status: profile.status,
    isProfilePublic: profile.isProfilePublic,
    isFeatured: profile.isFeatured,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}
