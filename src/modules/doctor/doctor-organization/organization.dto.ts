import { getAssetUrl, presentAssets, type StoredAsset } from '../../file-manager/index.js';
import type { IOrganization } from './organization.model.js';

const ASSET_URL_TTL_SECONDS = 900;

/** Fields that count towards the profile-completion percentage. */
const COMPLETION_CHECKS: Array<[string, (o: IOrganization) => boolean]> = [
  ['logo', (o) => Boolean(o.logo?.storageKey)],
  ['coverPhoto', (o) => Boolean(o.coverPhoto?.storageKey)],
  ['photos', (o) => o.photos.length > 0],
  ['description', (o) => Boolean(o.description)],
  ['email', (o) => Boolean(o.email)],
  ['location', (o) => Boolean(o.location?.coordinates?.length)],
  ['specialties', (o) => o.specialties.length > 0],
  ['services', (o) => o.services.length > 0],
  ['departments', (o) => o.departments.length > 0],
  ['openingHours', (o) => o.isOpen24x7 || o.operatingHours.length > 0],
  ['registrationNumber', (o) => Boolean(o.registration?.establishmentRegistrationNumber)],
  ['registrationCertificate', (o) => Boolean(o.registration?.certificate?.storageKey)],
];

function urlOf(asset?: StoredAsset | null): Promise<string | null> {
  return asset?.storageKey
    ? getAssetUrl(asset, { expiresInSeconds: ASSET_URL_TTL_SECONDS })
    : Promise.resolve(null);
}

function plainAsset(value: unknown): StoredAsset | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const plain = typeof (value as { toObject?: unknown }).toObject === 'function'
    ? (value as { toObject(): StoredAsset }).toObject()
    : (value as StoredAsset);
  return plain.storageKey ? plain : undefined;
}

/** ownerUserId may be a raw ObjectId or a populated user. */
function ownerOf(organization: IOrganization) {
  const owner = organization.ownerUserId as unknown as { _id?: unknown; email?: string; isActive?: boolean };
  return owner?._id
    ? { id: String(owner._id), email: owner.email, isActive: owner.isActive }
    : { id: String(organization.ownerUserId) };
}

/** Great-circle distance in km, rounded to 0.1. */
export function distanceKm(from: [number, number], to?: number[]): number | null {
  if (!to || to.length !== 2) return null;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const [lng1, lat1] = from;
  const [lng2, lat2] = to;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return Math.round(6371 * 2 * Math.asin(Math.sqrt(a)) * 10) / 10;
}

/** Full organization, returned to its owner and to admins. */
export async function toOrganizationResponse(organization: IOrganization) {
  // JSON round-trip turns ObjectIds/Dates into plain values before asset URLs are attached.
  const plain = JSON.parse(JSON.stringify(organization.toObject({ flattenMaps: true }))) as Record<string, unknown>;
  delete plain.__v;
  const missing = COMPLETION_CHECKS.filter(([, check]) => !check(organization)).map(([field]) => field);

  return {
    ...(await presentAssets(plain, { expiresInSeconds: ASSET_URL_TTL_SECONDS })),
    id: String(organization._id),
    profileCompletion: {
      percentage: Math.round(((COMPLETION_CHECKS.length - missing.length) / COMPLETION_CHECKS.length) * 100),
      missingFields: missing,
    },
  };
}

/** Compact row for the owner's and admins' lists. */
export async function toOrganizationSummary(organization: IOrganization) {
  return {
    id: String(organization._id),
    organizationCode: organization.organizationCode,
    slug: organization.slug ?? null,
    name: organization.name,
    type: organization.type,
    city: organization.address?.city ?? null,
    phone: organization.phone,
    logoUrl: await urlOf(plainAsset(organization.logo)),
    owner: ownerOf(organization),
    activeDoctors: organization.stats?.activeDoctors ?? 0,
    isAcceptingJoinRequests: organization.isAcceptingJoinRequests,
    verificationStatus: organization.verificationStatus,
    submittedForVerificationAt: organization.submittedForVerificationAt ?? null,
    isListed: organization.isListed,
    status: organization.status,
    createdAt: organization.createdAt,
    updatedAt: organization.updatedAt,
  };
}

/** Search result card shown to doctors browsing organizations. */
export async function toOrganizationCard(organization: IOrganization, near?: [number, number]) {
  return {
    id: String(organization._id),
    organizationCode: organization.organizationCode,
    slug: organization.slug ?? null,
    name: organization.name,
    type: organization.type,
    tagline: organization.tagline ?? null,
    logoUrl: await urlOf(plainAsset(organization.logo)),
    address: organization.toObject().address,
    phone: organization.phone,
    specialties: organization.specialties,
    hasEmergencyServices: organization.hasEmergencyServices,
    isOpen24x7: organization.isOpen24x7,
    isAcceptingJoinRequests: organization.isAcceptingJoinRequests,
    activeDoctors: organization.stats?.activeDoctors ?? 0,
    ...(near ? { distanceKm: distanceKm(near, organization.location?.coordinates) } : {}),
  };
}

/**
 * Read-only page of another doctor's organization. Leaves out legal documents, tax numbers,
 * verification notes, managers and audit fields.
 */
export async function toOrganizationPublic(organization: IOrganization, viewerUserId: string) {
  const plain = organization.toObject() as unknown as Record<string, any>;
  return {
    ...(await toOrganizationCard(organization)),
    ownershipType: organization.ownershipType ?? null,
    description: organization.description ?? null,
    establishedYear: organization.establishedYear ?? null,
    coverPhotoUrl: await urlOf(plainAsset(organization.coverPhoto)),
    photoUrls: await Promise.all(organization.photos.map((photo) => urlOf(plainAsset(photo)))),
    alternatePhone: organization.alternatePhone ?? null,
    emergencyPhone: organization.emergencyPhone ?? null,
    email: organization.email ?? null,
    website: organization.website ?? null,
    location: plain.location ?? null,
    directions: organization.directions ?? null,
    services: organization.services,
    facilities: organization.facilities,
    departments: (plain.departments ?? []).map(({ name, description, floor, phone }: Record<string, unknown>) => ({
      name, description, floor, phone,
    })),
    languagesSpoken: organization.languagesSpoken,
    bedCount: organization.bedCount ?? null,
    icuBedCount: organization.icuBedCount ?? null,
    timezone: organization.timezone,
    operatingHours: (plain.operatingHours ?? []).map(({ dayOfWeek, openTime, closeTime }: Record<string, unknown>) => ({
      dayOfWeek, openTime, closeTime,
    })),
    accreditations: (plain.accreditations ?? []).map(({ body, name, validUntil }: Record<string, unknown>) => ({
      body, name, validUntil,
    })),
    isVerified: organization.verificationStatus === 'verified',
    isOwnOrganization: String(organization.ownerUserId) === viewerUserId,
  };
}
