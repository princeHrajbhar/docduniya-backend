export type { Actor } from '../doctor-profile/doctorProfile.types.js';
export { MAX_DOCUMENT_BYTES, UPLOAD_FIELD, UPLOAD_POLICIES } from '../doctor-profile/doctorProfile.types.js';

/** A doctor can own at most this many organizations (keeps spam and duplicates in check). */
export const MAX_ORGANIZATIONS_PER_OWNER = 10;

/**
 * Single files that sit directly on the organization.
 * URL segment -> model path.
 */
export const ORGANIZATION_ASSET_SLOTS = {
  logo: { path: 'logo', policy: 'image' },
  'cover-photo': { path: 'coverPhoto', policy: 'image' },
  'registration-certificate': { path: 'registration.certificate', policy: 'document', requires: 'registration' },
} as const;

export type OrganizationAssetSlot = keyof typeof ORGANIZATION_ASSET_SLOTS;

/**
 * Fields an admin checks when verifying. If the owner changes any of them after
 * submitting or after verification, the organization goes back to `pending` and is unlisted.
 */
export const VERIFIED_FIELDS = ['name', 'type', 'address', 'registration'] as const;

/** Fields inside `registration` that the admin verified (the certificate is handled separately). */
export const VERIFIED_REGISTRATION_FIELDS = ['establishmentRegistrationNumber', 'registrationAuthority'] as const;

/** Value a field returns to when the client clears it with `null`. */
export const CLEARED_VALUES: Record<string, () => unknown> = {
  timezone: () => 'Asia/Kolkata',
  isOpen24x7: () => false,
  hasEmergencyServices: () => false,
  isAcceptingJoinRequests: () => true,
  isListed: () => false,
};
