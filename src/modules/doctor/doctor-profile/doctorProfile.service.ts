import crypto from 'node:crypto';
import mongoose, { type FilterQuery, type SortOrder } from 'mongoose';
import slugify from 'slugify';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { deleteAsset, deleteAssets, uploadAsset, type StoredAsset } from '../../file-manager/index.js';
import { USER_ROLES, User } from '../../auth/auth.model.js';
import { deleteReviewsForDoctorProfile } from '../doctor-review/doctorReview.service.js';
import { deleteSchedulesForDoctor } from '../doctor-availability/doctorAvailability.service.js';
import {
  cancelUpcomingAppointments,
  safeReconcileAvailabilityIssues,
} from '../appointment/appointment.availability.js';
import { DoctorProfile, LIMITS, type IDoctorProfile } from './doctorProfile.model.js';
import {
  ITEM_DOCUMENT_SECTIONS,
  MANAGED_SECTIONS,
  ONLINE_CONSULTATION_MODES,
  PROFILE_ASSET_SLOTS,
  UPLOAD_POLICIES,
  type Actor,
  type ItemDocumentSection,
  type ManagedSection,
  type ProfileAssetSlot,
  type VerifiableSection,
} from './doctorProfile.types.js';
import type {
  AdminCreateDoctorProfileInput,
  CreateDoctorProfileInput,
  DoctorProfileChanges,
  DoctorProfileListQuery,
  StatusChange,
  VerificationDecision,
} from './doctorProfile.validation.js';

type Subdoc = mongoose.Types.Subdocument & Record<string, unknown>;
type ProfileFields = CreateDoctorProfileInput | Omit<AdminCreateDoctorProfileInput, 'userId'>;
type VerificationStatus = IDoctorProfile['verificationStatus'];
type AgreementsInput = { acceptTerms?: true; acceptPrivacyPolicy?: true; acceptTelemedicineGuidelines?: true };

/** The account number is `select: false` in the model; profile operations always need it. */
const WITH_ACCOUNT_NUMBER = '+payoutDetails.accountNumber';
const USER_SUMMARY_FIELDS = 'email role isVerified isActive';

const DOCTOR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no 0/O/1/I
const CREATE_ATTEMPTS = 5;

const PAYOUT_FIELDS = [
  'accountHolderName',
  'bankName',
  'branchName',
  'accountNumber',
  'accountType',
  'ifscCode',
  'upiId',
  'gstNumber',
] as const;

/** Value a field returns to when the client clears it with `null`. */
const CLEARED_VALUES: Record<string, () => unknown> = {
  salutation: () => 'dr',
  systemOfMedicine: () => 'allopathy',
  timezone: () => 'Asia/Kolkata',
  consultationModes: () => ['in_person'],
  communicationPreferences: () => ({}),
  isAcceptingNewPatients: () => true,
  availableForEmergency: () => false,
  isProfilePublic: () => false,
};

const MANAGED_SECTION_NAMES = Object.keys(MANAGED_SECTIONS) as ManagedSection[];

/** List sort options that read the MongoDB-calculated rating summary. */
const RATING_SORT_FIELDS: Record<string, string> = {
  averageRating: 'ratingSummary.averageRating',
  totalReviews: 'ratingSummary.totalReviews',
};

export class DoctorProfileService {
  // =========================================================================
  // Lookups
  // =========================================================================

  async getOwn(userId: string): Promise<IDoctorProfile> {
    const profile = await DoctorProfile.findOne({ userId })
      .select(WITH_ACCOUNT_NUMBER)
      .populate('userId', USER_SUMMARY_FIELDS);
    if (!profile) throw new AppError('You have not created your doctor profile yet', 404, ErrorCode.BAD_REQUEST);
    return profile;
  }

  async getById(id: string): Promise<IDoctorProfile> {
    const profile = await DoctorProfile.findById(id)
      .select(WITH_ACCOUNT_NUMBER)
      .populate('userId', USER_SUMMARY_FIELDS);
    if (!profile) throw new AppError('Doctor profile not found', 404, ErrorCode.BAD_REQUEST);
    return profile;
  }

  /** The profile an actor is working on: their own, or the one named in the admin URL. */
  async resolve(actor: Actor, profileId?: string): Promise<IDoctorProfile> {
    return actor.isAdmin && profileId ? this.getById(profileId) : this.getOwn(actor.userId);
  }

  async list(query: DoctorProfileListQuery) {
    const filter: FilterQuery<IDoctorProfile> = {};
    const and: FilterQuery<IDoctorProfile>[] = [];

    if (query.systemOfMedicine) filter.systemOfMedicine = query.systemOfMedicine;
    if (query.consultationMode) filter.consultationModes = query.consultationMode;
    if (query.verificationStatus) filter.verificationStatus = query.verificationStatus;
    if (query.status) filter.status = query.status;
    if (query.isProfilePublic !== undefined) filter.isProfilePublic = query.isProfilePublic;
    if (query.isFeatured !== undefined) filter.isFeatured = query.isFeatured;
    if (query.minRating !== undefined) filter['ratingSummary.averageRating'] = { $gte: query.minRating };
    if (query.specialization) {
      const specialization = new RegExp(escapeRegExp(query.specialization), 'i');
      and.push({ $or: [{ primarySpecialization: specialization }, { additionalSpecializations: specialization }] });
    }
    if (query.city) {
      const city = new RegExp(`^${escapeRegExp(query.city)}$`, 'i');
      and.push({ $or: [{ 'practiceLocations.address.city': city }, { 'address.city': city }] });
    }
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      and.push({
        $or: [
          { doctorCode: search },
          { slug: search },
          { firstName: search },
          { lastName: search },
          { phone: search },
          { email: search },
          { primarySpecialization: search },
          { 'registrations.registrationNumber': search },
        ],
      });
    }
    if (and.length) filter.$and = and;

    const direction: SortOrder = query.sortOrder === 'asc' ? 1 : -1;
    const sortField = RATING_SORT_FIELDS[query.sortBy] ?? query.sortBy;
    const [profiles, total] = await Promise.all([
      DoctorProfile.find(filter)
        .sort({ [sortField]: direction, _id: direction })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .populate('userId', USER_SUMMARY_FIELDS)
        .exec(),
      DoctorProfile.countDocuments(filter),
    ]);
    return { profiles, total };
  }

  // =========================================================================
  // Create / update / delete
  // =========================================================================

  async createOwn(userId: string, input: CreateDoctorProfileInput): Promise<IDoctorProfile> {
    return this.create(userId, input, userId);
  }

  async createForUser(input: AdminCreateDoctorProfileInput, actorUserId: string): Promise<IDoctorProfile> {
    const { userId, ...fields } = input;
    return this.create(userId, fields, actorUserId);
  }

  async update(profile: IDoctorProfile, changes: DoctorProfileChanges, actor: Actor): Promise<IDoctorProfile> {
    if (!actor.isAdmin) assertEditableByDoctor(profile);

    const detachedAssets: StoredAsset[] = [];
    let requestedVisibility: boolean | undefined;

    for (const [field, value] of Object.entries(changes)) {
      if (value === undefined) continue;

      if (field === 'isProfilePublic') {
        requestedVisibility = value === true;
      } else if (field === 'agreements') {
        profile.set('agreements', acceptAgreements(profile, value as AgreementsInput));
      } else if (field === 'payoutDetails') {
        if (value === null) profile.set('payoutDetails', undefined);
        else mergePayoutDetails(profile, value as Record<string, unknown>);
      } else if (field === 'professionalIndemnity') {
        mergeProfessionalIndemnity(profile, value as Record<string, unknown> | null, detachedAssets);
      } else if (isManagedSection(field)) {
        mergeManagedSection(profile, field, (value ?? []) as Array<Record<string, unknown>>, detachedAssets);
      } else if (value === null) {
        clearField(profile, field);
      } else {
        profile.set(field, value);
      }
    }

    reconcileProfileVerification(profile);
    if (requestedVisibility === true) assertCanBePublic(profile);
    if (requestedVisibility !== undefined) profile.isProfilePublic = requestedVisibility;

    await this.save(profile, actor);
    await removeDetachedAssets(profile, detachedAssets);
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id, fields: Object.keys(changes) }, 'Doctor profile updated');
    return profile;
  }

  async remove(profile: IDoctorProfile, actor: Actor): Promise<void> {
    const assets = allAssetsOf(profile);
    await DoctorProfile.deleteOne({ _id: profile._id });
    await deleteReviewsForDoctorProfile(profile._id);
    await deleteSchedulesForDoctor(profile._id);
    await cancelUpcomingAppointments({ doctorId: profile._id }, 'doctor_unavailable', 'The doctor is no longer on the platform');
    await deleteAssets(assets).catch((error) =>
      logger.error({ error, doctorProfileId: profile._id }, 'Doctor profile deleted but some files could not be removed'),
    );
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id }, 'Doctor profile deleted');
  }

  // =========================================================================
  // Verification & status workflow
  // =========================================================================

  /** Doctor asks an admin to review their credentials. */
  async submitForVerification(profile: IDoctorProfile, actor: Actor): Promise<IDoctorProfile> {
    assertEditableByDoctor(profile);
    if (profile.verificationStatus === 'under_review') {
      throw new AppError('Your profile is already under review', 409, ErrorCode.DUPLICATE_ENTRY);
    }
    if (profile.verificationStatus === 'verified') {
      throw new AppError('Your profile is already verified', 409, ErrorCode.DUPLICATE_ENTRY);
    }

    const missing: string[] = [];
    if (!profile.registrations.some((r) => r.certificate?.storageKey)) {
      missing.push('at least one medical registration with its certificate uploaded');
    }
    if (profile.qualifications.length === 0) missing.push('at least one qualification');
    if (!profile.agreements?.termsAcceptedAt) missing.push('acceptance of the terms of service');
    if (!profile.agreements?.privacyPolicyAcceptedAt) missing.push('acceptance of the privacy policy');
    if (missing.length) {
      throw new AppError(`Before submitting for verification, add: ${missing.join('; ')}`, 400, ErrorCode.VALIDATION_ERROR);
    }

    profile.verificationStatus = 'under_review';
    profile.submittedForVerificationAt = new Date();
    profile.set('verificationNotes', undefined);
    await this.save(profile, actor);
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id }, 'Doctor profile submitted for verification');
    return profile;
  }

  async decideVerification(profile: IDoctorProfile, decision: VerificationDecision, actor: Actor): Promise<IDoctorProfile> {
    profile.verificationStatus = decision.status;
    profile.set('verificationNotes', decision.notes);
    stampVerification(profile, decision.status, actor);
    if (decision.status !== 'verified') profile.isProfilePublic = false;
    await this.save(profile, actor);
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id, status: decision.status }, 'Doctor verification decided');
    return profile;
  }

  async verifyItem(
    profile: IDoctorProfile,
    section: VerifiableSection,
    itemId: string,
    status: VerificationStatus,
    actor: Actor,
  ): Promise<IDoctorProfile> {
    const item = findItem(profile, section, itemId);
    item.set('verificationStatus', status);
    stampVerification(item, status, actor);
    reconcileProfileVerification(profile);
    await this.save(profile, actor);
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id, section, itemId, status }, 'Doctor credential verified');
    return profile;
  }

  async verifyPayout(profile: IDoctorProfile, status: VerificationStatus, actor: Actor): Promise<IDoctorProfile> {
    if (!profile.payoutDetails) {
      throw new AppError('This doctor has not added payout details', 400, ErrorCode.BAD_REQUEST);
    }
    profile.set('payoutDetails.verificationStatus', status);
    await this.save(profile, actor);
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id, status }, 'Doctor payout details verified');
    return profile;
  }

  async changeStatus(profile: IDoctorProfile, change: StatusChange, actor: Actor): Promise<IDoctorProfile> {
    profile.status = change.status;
    profile.set('statusReason', change.status === 'active' ? undefined : change.reason);
    if (change.status !== 'active') profile.isProfilePublic = false;
    await this.save(profile, actor);
    logger.info({ actorUserId: actor.userId, doctorProfileId: profile._id, status: change.status }, 'Doctor status changed');
    await safeReconcileAvailabilityIssues({ doctorId: profile._id });
    return profile;
  }

  // =========================================================================
  // Files
  // =========================================================================

  async setProfileAsset(profile: IDoctorProfile, slotName: ProfileAssetSlot, file: Express.Multer.File, actor: Actor) {
    if (!actor.isAdmin) assertEditableByDoctor(profile);
    const slot = PROFILE_ASSET_SLOTS[slotName];
    assertFileAllowed(file, slot.policy);
    if ('requires' in slot && !profile.get(slot.requires)) {
      throw new AppError('Add professional indemnity details before uploading its document', 400, ErrorCode.BAD_REQUEST);
    }

    const previous = assetAt(profile, slot.path);
    const asset = await uploadFor(profile, file, slotName);
    await this.saveWithNewAsset(profile, actor, asset, () => profile.set(slot.path, asset));
    if (previous) await removeDetachedAssets(profile, [previous]);
    return profile;
  }

  async removeProfileAsset(profile: IDoctorProfile, slotName: ProfileAssetSlot, actor: Actor) {
    if (!actor.isAdmin) assertEditableByDoctor(profile);
    const slot = PROFILE_ASSET_SLOTS[slotName];
    const previous = assetAt(profile, slot.path);
    if (!previous) throw new AppError('There is no file to remove', 404, ErrorCode.BAD_REQUEST);

    profile.set(slot.path, undefined);
    await this.save(profile, actor);
    await removeDetachedAssets(profile, [previous]);
    return profile;
  }

  async setItemDocument(
    profile: IDoctorProfile,
    sectionName: ItemDocumentSection,
    itemId: string,
    file: Express.Multer.File,
    actor: Actor,
  ) {
    if (!actor.isAdmin) assertEditableByDoctor(profile);
    assertFileAllowed(file, 'document');
    const { path, field } = ITEM_DOCUMENT_SECTIONS[sectionName];
    const item = findItem(profile, path, itemId);

    const previous = assetOf(item.get(field));
    const asset = await uploadFor(profile, file, `${sectionName}-${field}`);
    await this.saveWithNewAsset(profile, actor, asset, () => {
      item.set(field, asset);
      resetItemVerification(item, path);
      reconcileProfileVerification(profile);
    });
    if (previous) await removeDetachedAssets(profile, [previous]);
    return profile;
  }

  async removeItemDocument(profile: IDoctorProfile, sectionName: ItemDocumentSection, itemId: string, actor: Actor) {
    if (!actor.isAdmin) assertEditableByDoctor(profile);
    const { path, field } = ITEM_DOCUMENT_SECTIONS[sectionName];
    const item = findItem(profile, path, itemId);
    const previous = assetOf(item.get(field));
    if (!previous) throw new AppError('This entry has no document', 404, ErrorCode.BAD_REQUEST);

    item.set(field, undefined);
    resetItemVerification(item, path);
    reconcileProfileVerification(profile);
    await this.save(profile, actor);
    await removeDetachedAssets(profile, [previous]);
    return profile;
  }

  async addLocationPhoto(profile: IDoctorProfile, locationId: string, file: Express.Multer.File, actor: Actor) {
    if (!actor.isAdmin) assertEditableByDoctor(profile);
    assertFileAllowed(file, 'image');
    const location = findItem(profile, 'practiceLocations', locationId);
    const photos = location.get('photos') as StoredAsset[];
    if (photos.length >= LIMITS.locationPhotos) {
      throw new AppError(`A practice location can have at most ${LIMITS.locationPhotos} photos`, 400, ErrorCode.BAD_REQUEST);
    }

    const asset = await uploadFor(profile, file, 'practice-location-photo');
    await this.saveWithNewAsset(profile, actor, asset, () => photos.push(asset));
    return profile;
  }

  async removeLocationPhoto(profile: IDoctorProfile, locationId: string, photoIndex: number, actor: Actor) {
    if (!actor.isAdmin) assertEditableByDoctor(profile);
    const location = findItem(profile, 'practiceLocations', locationId);
    const photos = location.get('photos') as StoredAsset[];
    const previous = assetOf(photos[photoIndex]);
    if (!previous) throw new AppError('Photo not found', 404, ErrorCode.BAD_REQUEST);

    photos.splice(photoIndex, 1);
    await this.save(profile, actor);
    await removeDetachedAssets(profile, [previous]);
    return profile;
  }

  // =========================================================================
  // Internals
  // =========================================================================

  private async create(userId: string, input: ProfileFields, actorUserId: string): Promise<IDoctorProfile> {
    const owner = await User.findById(userId).select('role').lean();
    if (!owner) throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    if (owner.role !== USER_ROLES.DOCTOR) {
      throw new AppError('Doctor profiles can only be created for accounts with the doctor role', 400, ErrorCode.BAD_REQUEST);
    }
    if (await DoctorProfile.exists({ userId })) {
      throw new AppError('A doctor profile already exists for this account', 409, ErrorCode.DUPLICATE_ENTRY);
    }

    const { agreements, payoutDetails, isProfilePublic, slug, ...fields } = input as ProfileFields & {
      agreements?: AgreementsInput;
      isProfilePublic?: boolean;
    };
    if (isProfilePublic) {
      throw new AppError('A new profile cannot be public until it has been verified', 400, ErrorCode.BAD_REQUEST);
    }

    const now = new Date();
    for (let attempt = 1; attempt <= CREATE_ATTEMPTS; attempt += 1) {
      const doctorCode = generateDoctorCode();
      try {
        const profile = await DoctorProfile.create({
          ...fields,
          userId,
          doctorCode,
          slug: slug ?? (await suggestSlug(input, doctorCode)),
          ...(payoutDetails ? { payoutDetails: { ...payoutDetails, verificationStatus: 'pending' } } : {}),
          ...(agreements ? { agreements: agreementTimestamps({}, agreements, now) } : {}),
          createdBy: actorUserId,
          updatedBy: actorUserId,
        });
        logger.info({ actorUserId, userId, doctorProfileId: profile._id }, 'Doctor profile created');
        return this.getById(String(profile._id));
      } catch (error) {
        const field = duplicateKeyField(error);
        const retryable = field === 'doctorCode' || (field === 'slug' && !slug);
        if (retryable && attempt < CREATE_ATTEMPTS) continue;
        throw mapPersistenceError(error);
      }
    }
    throw new AppError('Could not allocate a doctor code, please retry', 500, ErrorCode.INTERNAL);
  }

  private async save(profile: IDoctorProfile, actor: Actor): Promise<void> {
    profile.set('updatedBy', actor.userId);
    try {
      await profile.save();
    } catch (error) {
      throw mapPersistenceError(error);
    }
  }

  /** Applies a change that references a freshly uploaded file; removes the file again if saving fails. */
  private async saveWithNewAsset(profile: IDoctorProfile, actor: Actor, asset: StoredAsset, apply: () => void) {
    try {
      apply();
      await this.save(profile, actor);
    } catch (error) {
      await deleteAsset(asset).catch(() => undefined);
      throw error;
    }
  }
}

/**
 * Removes the doctor profile (and every stored file) owned by a user.
 * Called when the user account itself is deleted.
 */
export async function deleteDoctorProfileForUser(userId: string, actorUserId: string): Promise<void> {
  const profile = await DoctorProfile.findOne({ userId });
  if (profile) await new DoctorProfileService().remove(profile, { userId: actorUserId, isAdmin: true });
}

// ===========================================================================
// Rules
// ===========================================================================

function assertEditableByDoctor(profile: IDoctorProfile): void {
  if (profile.status !== 'active') {
    throw new AppError(
      `Your doctor profile is ${profile.status} and cannot be changed. Please contact support.`,
      403,
      ErrorCode.FORBIDDEN,
    );
  }
}

/** A profile is only listed publicly once it is trustworthy and the doctor has accepted the required terms. */
function assertCanBePublic(profile: IDoctorProfile): void {
  const problems: string[] = [];
  if (profile.status !== 'active') problems.push(`the profile is ${profile.status}`);
  if (profile.verificationStatus !== 'verified') problems.push('the profile is not verified yet');
  if (!profile.agreements?.termsAcceptedAt) problems.push('the terms of service are not accepted');
  if (!profile.agreements?.privacyPolicyAcceptedAt) problems.push('the privacy policy is not accepted');
  const offersOnline = profile.consultationModes.some((mode) =>
    (ONLINE_CONSULTATION_MODES as readonly string[]).includes(mode),
  );
  if (offersOnline && !profile.agreements?.telemedicineGuidelinesAcceptedAt) {
    problems.push('online consultations are offered but the Telemedicine Practice Guidelines are not accepted');
  }
  if (problems.length) {
    throw new AppError(`The profile cannot be made public: ${problems.join('; ')}`, 400, ErrorCode.BAD_REQUEST);
  }
}

/** A verified doctor must keep at least one verified registration; otherwise they go back to pending. */
function reconcileProfileVerification(profile: IDoctorProfile): void {
  if (profile.verificationStatus !== 'verified') return;
  if (profile.registrations.some((r) => r.verificationStatus === 'verified')) return;
  profile.verificationStatus = 'pending';
  profile.set('verifiedAt', undefined);
  profile.set('verifiedBy', undefined);
  profile.set('verificationNotes', 'Re-verification required: medical registration details changed');
  profile.isProfilePublic = false;
}

function stampVerification(target: { set(path: string, value: unknown): unknown }, status: VerificationStatus, actor: Actor) {
  target.set('verifiedAt', status === 'verified' ? new Date() : undefined);
  target.set('verifiedBy', status === 'verified' ? actor.userId : undefined);
}

function resetItemVerification(item: Subdoc, path: string): void {
  if (!(path in MANAGED_SECTIONS) || !MANAGED_SECTIONS[path as ManagedSection].verification) return;
  item.set('verificationStatus', 'pending');
  item.set('verifiedAt', undefined);
  item.set('verifiedBy', undefined);
}

// ===========================================================================
// Update helpers
// ===========================================================================

function isManagedSection(field: string): field is ManagedSection {
  return (MANAGED_SECTION_NAMES as string[]).includes(field);
}

function clearField(profile: IDoctorProfile, field: string): void {
  if (Array.isArray(profile.get(field))) profile.set(field, []);
  else if (CLEARED_VALUES[field]) profile.set(field, CLEARED_VALUES[field]());
  else profile.set(field, undefined);
}

function agreementTimestamps(current: Record<string, unknown>, input: AgreementsInput, now: Date) {
  return {
    ...current,
    ...(input.acceptTerms && !current.termsAcceptedAt ? { termsAcceptedAt: now } : {}),
    ...(input.acceptPrivacyPolicy && !current.privacyPolicyAcceptedAt ? { privacyPolicyAcceptedAt: now } : {}),
    ...(input.acceptTelemedicineGuidelines && !current.telemedicineGuidelinesAcceptedAt
      ? { telemedicineGuidelinesAcceptedAt: now }
      : {}),
  };
}

function acceptAgreements(profile: IDoctorProfile, input: AgreementsInput) {
  const current = (profile.toObject().agreements ?? {}) as Record<string, unknown>;
  return agreementTimestamps(current, input, new Date());
}

/**
 * Replaces a list section while preserving server-managed data. Entries sent with an
 * existing `_id` keep their uploaded files (and their verification, if nothing that was
 * verified changed). Entries left out are removed together with their files.
 */
function mergeManagedSection(
  profile: IDoctorProfile,
  section: ManagedSection,
  incoming: Array<Record<string, unknown>>,
  detached: StoredAsset[],
): void {
  const config = MANAGED_SECTIONS[section];
  const existing = (profile.get(section) as Subdoc[]).map((entry) => entry.toObject() as Record<string, unknown>);
  const byId = new Map(existing.map((entry) => [String(entry._id), entry]));
  const kept = new Set<string>();

  const merged = incoming.map((entry) => {
    const { _id, ...fields } = entry;
    if (!_id) return config.verification ? { ...fields, verificationStatus: 'pending' } : fields;

    const id = String(_id);
    const previous = byId.get(id);
    if (!previous) throw new AppError(`Unknown ${section} entry id ${id}`, 400, ErrorCode.VALIDATION_ERROR);
    if (kept.has(id)) throw new AppError(`Duplicate ${section} entry id ${id}`, 400, ErrorCode.VALIDATION_ERROR);
    kept.add(id);

    const next: Record<string, unknown> = { _id: id, ...fields };
    for (const key of config.keep) if (previous[key] !== undefined) next[key] = previous[key];
    if (config.verification) {
      const unchanged = config.editable.every((key) => sameValue(previous[key], fields[key]));
      next.verificationStatus = unchanged ? previous.verificationStatus : 'pending';
      if (unchanged && previous.verifiedAt) next.verifiedAt = previous.verifiedAt;
      if (unchanged && previous.verifiedBy) next.verifiedBy = previous.verifiedBy;
    }
    return next;
  });

  for (const entry of existing) {
    if (kept.has(String(entry._id))) continue;
    for (const key of config.keep) detached.push(...assetsIn(entry[key]));
  }
  profile.set(section, merged);
}

function mergePayoutDetails(profile: IDoctorProfile, input: Record<string, unknown>): void {
  const previous = (profile.toObject().payoutDetails ?? undefined) as Record<string, unknown> | undefined;
  const next: Record<string, unknown> = { ...input };
  if (next.accountNumber === undefined && previous?.accountNumber) next.accountNumber = previous.accountNumber;

  const changed = !previous || PAYOUT_FIELDS.some((key) => !sameValue(previous[key], next[key]));
  next.verificationStatus = changed ? 'pending' : previous.verificationStatus;
  profile.set('payoutDetails', next);
}

function mergeProfessionalIndemnity(
  profile: IDoctorProfile,
  input: Record<string, unknown> | null,
  detached: StoredAsset[],
): void {
  const previous = profile.toObject().professionalIndemnity as Record<string, unknown> | undefined;
  const previousDocument = assetOf(previous?.document);

  if (input === null) {
    if (previousDocument) detached.push(previousDocument);
    profile.set('professionalIndemnity', undefined);
    return;
  }

  const samePolicy = previous && sameValue(previous.policyNumber, input.policyNumber);
  if (previousDocument && !samePolicy) detached.push(previousDocument);
  profile.set('professionalIndemnity', {
    ...input,
    ...(previousDocument && samePolicy ? { document: previousDocument } : {}),
  });
}

function sameValue(a: unknown, b: unknown): boolean {
  const normalize = (value: unknown) => (value instanceof Date ? value.toISOString() : (value ?? null));
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

// ===========================================================================
// File helpers
// ===========================================================================

function assertFileAllowed(file: Express.Multer.File, policyName: keyof typeof UPLOAD_POLICIES): void {
  const policy = UPLOAD_POLICIES[policyName];
  if (!(policy.mimeTypes as readonly string[]).includes(file.mimetype)) {
    throw new AppError(
      policyName === 'image' ? 'Only image files are allowed here' : 'Only image or PDF files are allowed here',
      400,
      ErrorCode.VALIDATION_ERROR,
    );
  }
  if (file.size > policy.maxBytes) {
    throw new AppError(`File is too large (max ${policy.maxBytes / (1024 * 1024)} MB)`, 400, ErrorCode.VALIDATION_ERROR);
  }
}

function uploadFor(profile: IDoctorProfile, file: Express.Multer.File, purpose: string): Promise<StoredAsset> {
  return uploadAsset({
    file,
    folder: `doctors/${ownerIdOf(profile)}/${purpose}`,
    visibility: 'private',
    filename: `${profile.doctorCode.toLowerCase()}-${purpose}`,
  });
}

function findItem(profile: IDoctorProfile, path: string, itemId: string): Subdoc {
  const item = (profile.get(path) as mongoose.Types.DocumentArray<Subdoc>).id(itemId);
  if (!item) throw new AppError('Entry not found', 404, ErrorCode.BAD_REQUEST);
  return item;
}

function assetOf(value: unknown): StoredAsset | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const plain = typeof (value as { toObject?: unknown }).toObject === 'function'
    ? (value as { toObject(): unknown }).toObject()
    : value;
  return (plain as StoredAsset).storageKey ? (plain as StoredAsset) : undefined;
}

function assetsIn(value: unknown): StoredAsset[] {
  if (Array.isArray(value)) return value.map(assetOf).filter((asset): asset is StoredAsset => Boolean(asset));
  const asset = assetOf(value);
  return asset ? [asset] : [];
}

function assetAt(profile: IDoctorProfile, path: string): StoredAsset | undefined {
  return assetOf(profile.get(path));
}

function allAssetsOf(profile: IDoctorProfile): StoredAsset[] {
  const plain = profile.toObject() as Record<string, unknown>;
  const assets: StoredAsset[] = [];
  for (const slot of Object.values(PROFILE_ASSET_SLOTS)) assets.push(...assetsIn(profile.get(slot.path)));
  for (const section of MANAGED_SECTION_NAMES) {
    for (const entry of (plain[section] ?? []) as Array<Record<string, unknown>>) {
      for (const key of MANAGED_SECTIONS[section].keep) assets.push(...assetsIn(entry[key]));
    }
  }
  return assets;
}

async function removeDetachedAssets(profile: IDoctorProfile, assets: StoredAsset[]): Promise<void> {
  if (!assets.length) return;
  await deleteAssets(assets).catch((error) =>
    logger.error({ error, doctorProfileId: profile._id }, 'Replaced or removed doctor files could not be deleted'),
  );
}

// ===========================================================================
// Misc helpers
// ===========================================================================

/** userId may be a raw ObjectId or a populated user document. */
function ownerIdOf(profile: IDoctorProfile): string {
  const value = profile.userId as unknown as { _id?: unknown };
  return String(value?._id ?? profile.userId);
}

function generateDoctorCode(): string {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (const byte of bytes) code += DOCTOR_CODE_ALPHABET[byte % DOCTOR_CODE_ALPHABET.length];
  return `DR${code}`;
}

/** e.g. "dr-anita-sharma-cardiology"; a short suffix is added when that is taken. */
async function suggestSlug(input: ProfileFields, doctorCode: string): Promise<string> {
  const base = slugify(
    ['dr', input.firstName, input.lastName, input.primarySpecialization].filter(Boolean).join(' '),
    { lower: true, strict: true, trim: true },
  ).slice(0, 120) || 'doctor';
  const taken = await DoctorProfile.exists({ slug: base });
  return taken ? `${base}-${doctorCode.slice(2, 7).toLowerCase()}` : base;
}

function duplicateKeyField(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 11000) return undefined;
  const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
  return keyPattern ? Object.keys(keyPattern)[0] : 'unknown';
}

function mapPersistenceError(error: unknown): unknown {
  if (error instanceof mongoose.Error.VersionError) {
    return new AppError('This profile was changed by someone else. Reload it and try again.', 409, ErrorCode.DUPLICATE_ENTRY);
  }
  const messages: Record<string, string> = {
    userId: 'A doctor profile already exists for this account',
    slug: 'This profile URL (slug) is already taken',
    hprId: 'This HPR ID is already linked to another doctor',
    'registrations.council': 'This medical registration number is already registered to another doctor',
  };
  const field = duplicateKeyField(error);
  if (field === undefined) return error;
  return new AppError(messages[field] ?? 'Duplicate doctor profile value', 409, ErrorCode.DUPLICATE_ENTRY);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
