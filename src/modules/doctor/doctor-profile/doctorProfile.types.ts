import { IMAGE_MIME_TYPES } from '../../file-manager/index.js';

/** Who is acting on a profile: the doctor themself, or an admin / super-admin. */
export interface Actor {
  userId: string;
  isAdmin: boolean;
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'] as const;
const IMAGE_OR_PDF_MIME_TYPES = [...IMAGE_MIME_TYPES, 'application/pdf'] as const;
const IMAGE_OR_PDF_EXTENSIONS = [...IMAGE_EXTENSIONS, 'pdf'] as const;

export const UPLOAD_FIELD = 'file';
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export const UPLOAD_POLICIES = {
  image: { mimeTypes: IMAGE_MIME_TYPES, extensions: IMAGE_EXTENSIONS, maxBytes: MAX_IMAGE_BYTES },
  document: { mimeTypes: IMAGE_OR_PDF_MIME_TYPES, extensions: IMAGE_OR_PDF_EXTENSIONS, maxBytes: MAX_DOCUMENT_BYTES },
} as const;

/**
 * Single files that sit directly on the profile.
 * URL segment -> model path.
 */
export const PROFILE_ASSET_SLOTS = {
  'profile-photo': { path: 'profilePhoto', policy: 'image' },
  'cover-photo': { path: 'coverPhoto', policy: 'image' },
  signature: { path: 'signature', policy: 'image' },
  stamp: { path: 'stamp', policy: 'image' },
  'indemnity-document': { path: 'professionalIndemnity.document', policy: 'document', requires: 'professionalIndemnity' },
} as const;

export type ProfileAssetSlot = keyof typeof PROFILE_ASSET_SLOTS;

/**
 * List sections whose entries carry one supporting document.
 * URL segment -> model array path and the document field on each entry.
 */
export const ITEM_DOCUMENT_SECTIONS = {
  registrations: { path: 'registrations', field: 'certificate' },
  qualifications: { path: 'qualifications', field: 'certificate' },
  'identity-documents': { path: 'identityDocuments', field: 'document' },
  certifications: { path: 'certifications', field: 'certificate' },
  'practice-locations': { path: 'practiceLocations', field: 'establishmentCertificate' },
} as const;

export type ItemDocumentSection = keyof typeof ITEM_DOCUMENT_SECTIONS;

/** List sections an admin verifies entry by entry. */
export const VERIFIABLE_SECTIONS = {
  registrations: 'registrations',
  qualifications: 'qualifications',
} as const;

export type VerifiableSection = keyof typeof VERIFIABLE_SECTIONS;

/**
 * Server-managed fields on list entries. Clients never send them; on update they are
 * carried over from the existing entry with the same `_id`.
 * `verification: true` means editing the entry resets it to `pending`.
 */
export const MANAGED_SECTIONS = {
  registrations: {
    keep: ['certificate'],
    verification: true,
    editable: ['council', 'registrationNumber', 'registrationType', 'registrationYear', 'issuedOn', 'state', 'validUntil'],
  },
  qualifications: {
    keep: ['certificate'],
    verification: true,
    editable: ['degree', 'level', 'specialization', 'institution', 'university', 'country', 'yearOfCompletion'],
  },
  identityDocuments: { keep: ['document'], verification: false, editable: [] },
  certifications: { keep: ['certificate'], verification: false, editable: [] },
  // organizationId is set by the organization-membership flow, never by the doctor directly.
  practiceLocations: { keep: ['establishmentCertificate', 'photos', 'organizationId'], verification: false, editable: [] },
} as const;

export type ManagedSection = keyof typeof MANAGED_SECTIONS;

/** Consultation modes that are delivered remotely (Telemedicine Practice Guidelines apply). */
export const ONLINE_CONSULTATION_MODES = ['video', 'audio', 'chat'] as const;
