import crypto from 'node:crypto';
import mongoose, { type FilterQuery, type SortOrder } from 'mongoose';
import slugify from 'slugify';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { deleteAsset, deleteAssets, uploadAsset, type StoredAsset } from '../../file-manager/index.js';
import { USER_ROLES, User } from '../../auth/auth.model.js';
import { Appointment } from '../appointment/appointment.model.js';
import { DoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { deleteSchedulesForOrganization } from '../doctor-availability/doctorAvailability.service.js';
import { safeReconcileAvailabilityIssues } from '../appointment/appointment.availability.js';
import { LIMITS, Organization, type IOrganization } from './organization.model.js';
import { OrganizationMembership } from './organizationMembership.model.js';
import {
  CLEARED_VALUES,
  MAX_ORGANIZATIONS_PER_OWNER,
  ORGANIZATION_ASSET_SLOTS,
  UPLOAD_POLICIES,
  VERIFIED_FIELDS,
  VERIFIED_REGISTRATION_FIELDS,
  type Actor,
  type OrganizationAssetSlot,
} from './organization.types.js';
import type {
  AdminCreateOrganizationInput,
  AdminOrganizationListQuery,
  BrowseOrganizationsQuery,
  CreateOrganizationInput,
  StatusChange,
  UpdateOrganizationInput,
  VerificationDecision,
} from './organization.validation.js';

type Subdoc = mongoose.Types.Subdocument & Record<string, unknown>;
type OrganizationFields = CreateOrganizationInput | Omit<AdminCreateOrganizationInput, 'ownerUserId'>;

const ORGANIZATION_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no 0/O/1/I
const CREATE_ATTEMPTS = 5;
const EARTH_RADIUS_KM = 6378.1;
const OWNER_SUMMARY_FIELDS = 'email isActive';

/** Only these are ever shown to doctors browsing for an organization to join. */
const LISTED_FILTER = { isListed: true, status: 'active', verificationStatus: 'verified' } as const;

const ADMIN_SORT_FIELDS: Record<string, string> = { activeDoctors: 'stats.activeDoctors' };

export class OrganizationService {
  // =========================================================================
  // Lookups
  // =========================================================================

  async getById(id: string): Promise<IOrganization> {
    const organization = await Organization.findById(id);
    if (!organization) throw new AppError('Organization not found', 404, ErrorCode.BAD_REQUEST);
    return organization;
  }

  /** An organization the doctor created. Others' organizations are reported as not found. */
  async getOwned(userId: string, id: string): Promise<IOrganization> {
    const organization = await Organization.findOne({ _id: id, ownerUserId: userId });
    if (!organization) throw new AppError('Organization not found', 404, ErrorCode.BAD_REQUEST);
    return organization;
  }

  /** The organization an actor works on: admins reach any, doctors only their own. */
  async resolve(actor: Actor, id: string): Promise<IOrganization> {
    return actor.isAdmin ? this.getById(id) : this.getOwned(actor.userId, id);
  }

  /** Read-only view for browsing: any listed organization, or one the viewer owns. */
  async getVisible(viewerUserId: string, id: string): Promise<IOrganization> {
    const organization = await Organization.findOne({ _id: id, $or: [LISTED_FILTER, { ownerUserId: viewerUserId }] });
    if (!organization) throw new AppError('Organization not found', 404, ErrorCode.BAD_REQUEST);
    return organization;
  }

  async listOwned(userId: string): Promise<IOrganization[]> {
    return Organization.find({ ownerUserId: userId }).sort({ createdAt: -1, _id: -1 }).exec();
  }

  /** Doctors looking for an organization to join: verified, listed and active only. */
  async browse(query: BrowseOrganizationsQuery) {
    const filter: FilterQuery<IOrganization> = { ...LISTED_FILTER };
    if (query.type) filter.type = query.type;
    if (query.city) filter['address.city'] = new RegExp(`^${escapeRegExp(query.city)}$`, 'i');
    if (query.specialty) filter.specialties = new RegExp(escapeRegExp(query.specialty), 'i');
    if (query.hasEmergencyServices !== undefined) filter.hasEmergencyServices = query.hasEmergencyServices;
    if (query.isOpen24x7 !== undefined) filter.isOpen24x7 = query.isOpen24x7;
    if (query.acceptingJoinRequests !== undefined) filter.isAcceptingJoinRequests = query.acceptingJoinRequests;
    if (query.search) filter.$text = { $search: query.search };

    let findFilter = filter;
    let countFilter = filter;
    let sort: Record<string, unknown> | undefined = query.search
      ? { score: { $meta: 'textScore' }, _id: 1 }
      : { name: 1, _id: 1 };

    if (query.lng !== undefined && query.lat !== undefined) {
      const centre: [number, number] = [query.lng, query.lat];
      countFilter = { ...filter, location: { $geoWithin: { $centerSphere: [centre, query.radiusKm / EARTH_RADIUS_KM] } } };
      if (query.search) {
        // $near cannot be combined with full-text search; keep relevance order within the radius.
        findFilter = countFilter;
      } else {
        // Nearest first.
        findFilter = {
          ...filter,
          location: { $near: { $geometry: { type: 'Point', coordinates: centre }, $maxDistance: query.radiusKm * 1000 } },
        };
        sort = undefined;
      }
    }

    const find = Organization.find(findFilter).skip((query.page - 1) * query.limit).limit(query.limit);
    if (sort) find.sort(sort as Record<string, SortOrder>);
    const [organizations, total] = await Promise.all([find.exec(), Organization.countDocuments(countFilter)]);
    return { organizations, total };
  }

  async adminList(query: AdminOrganizationListQuery) {
    const filter: FilterQuery<IOrganization> = {};
    if (query.type) filter.type = query.type;
    if (query.status) filter.status = query.status;
    if (query.verificationStatus) filter.verificationStatus = query.verificationStatus;
    if (query.isListed !== undefined) filter.isListed = query.isListed;
    if (query.ownerUserId) filter.ownerUserId = query.ownerUserId;
    if (query.city) filter['address.city'] = new RegExp(`^${escapeRegExp(query.city)}$`, 'i');
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      filter.$or = [
        { organizationCode: search },
        { name: search },
        { slug: search },
        { phone: search },
        { email: search },
        { 'address.city': search },
        { 'registration.establishmentRegistrationNumber': search },
      ];
    }

    const direction: SortOrder = query.sortOrder === 'asc' ? 1 : -1;
    const sortField = ADMIN_SORT_FIELDS[query.sortBy] ?? query.sortBy;
    const [organizations, total] = await Promise.all([
      Organization.find(filter)
        .sort({ [sortField]: direction, _id: direction })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .populate('ownerUserId', OWNER_SUMMARY_FIELDS)
        .exec(),
      Organization.countDocuments(filter),
    ]);
    return { organizations, total };
  }

  // =========================================================================
  // Create / update / delete
  // =========================================================================

  async createOwn(userId: string, input: CreateOrganizationInput): Promise<IOrganization> {
    return this.create(userId, input, userId);
  }

  async createForOwner(input: AdminCreateOrganizationInput, actorUserId: string): Promise<IOrganization> {
    const { ownerUserId, ...fields } = input;
    return this.create(ownerUserId, fields, actorUserId);
  }

  async update(organization: IOrganization, changes: UpdateOrganizationInput, actor: Actor): Promise<IOrganization> {
    if (!actor.isAdmin) assertEditableByOwner(organization);

    const verifiedBefore = verifiedSnapshot(organization);
    const detachedAssets: StoredAsset[] = [];
    let requestedListing: boolean | undefined;

    for (const [field, value] of Object.entries(changes)) {
      if (value === undefined) continue;

      if (field === 'isListed') {
        requestedListing = value === true;
      } else if (field === 'registration') {
        mergeRegistration(organization, value as Record<string, unknown> | null, detachedAssets);
      } else if (field === 'accreditations') {
        mergeAccreditations(organization, (value ?? []) as Array<Record<string, unknown>>, detachedAssets);
      } else if (value === null) {
        clearField(organization, field);
      } else {
        organization.set(field, value);
      }
    }

    // Admin edits are trusted; an owner changing what was checked needs a new check.
    if (!actor.isAdmin && verifiedSnapshot(organization) !== verifiedBefore) {
      requireReverification(organization, 'name, type, address or registration details changed');
    }
    if (requestedListing === true) assertCanBeListed(organization);
    if (requestedListing !== undefined) organization.isListed = requestedListing;

    await this.save(organization, actor);
    await removeDetachedAssets(organization, detachedAssets);
    logger.info({ actorUserId: actor.userId, organizationId: organization._id, fields: Object.keys(changes) }, 'Organization updated');
    return organization;
  }

  /**
   * Deletes the organization, its memberships and files, and unlinks doctors' practice locations.
   * Refused while patients still have upcoming appointments there (unless `force`, used when
   * the owner's account itself is deleted).
   */
  async remove(organization: IOrganization, actor: Actor, options: { force?: boolean } = {}): Promise<void> {
    if (!options.force) {
      if (!actor.isAdmin && organization.status === 'suspended') {
        throw new AppError('A suspended organization cannot be deleted. Please contact support.', 403, ErrorCode.FORBIDDEN);
      }
      const upcoming = await Appointment.exists({
        organizationId: organization._id,
        holdsSlot: true,
        scheduledStart: { $gte: new Date() },
      });
      if (upcoming) {
        throw new AppError(
          'This organization has upcoming appointments. Cancel or move them before deleting it.',
          409,
          ErrorCode.DUPLICATE_ENTRY,
        );
      }
    }

    const assets = allAssetsOf(organization);
    await Organization.deleteOne({ _id: organization._id });
    await Promise.all([
      OrganizationMembership.deleteMany({ organizationId: organization._id }),
      deleteSchedulesForOrganization(organization._id),
      DoctorProfile.updateMany(
        { 'practiceLocations.organizationId': organization._id },
        { $unset: { 'practiceLocations.$[location].organizationId': 1 } },
        { arrayFilters: [{ 'location.organizationId': organization._id }] },
      ),
    ]);
    await deleteAssets(assets).catch((error) =>
      logger.error({ error, organizationId: organization._id }, 'Organization deleted but some files could not be removed'),
    );
    logger.info({ actorUserId: actor.userId, organizationId: organization._id }, 'Organization deleted');
  }

  // =========================================================================
  // Verification & status workflow
  // =========================================================================

  /** The owner asks an admin to verify the organization. */
  async submitForVerification(organization: IOrganization, actor: Actor): Promise<IOrganization> {
    assertEditableByOwner(organization);
    if (organization.verificationStatus === 'under_review') {
      throw new AppError('This organization is already under review', 409, ErrorCode.DUPLICATE_ENTRY);
    }
    if (organization.verificationStatus === 'verified') {
      throw new AppError('This organization is already verified', 409, ErrorCode.DUPLICATE_ENTRY);
    }

    const missing: string[] = [];
    if (!organization.registration?.establishmentRegistrationNumber) missing.push('the establishment registration number');
    if (!organization.registration?.certificate?.storageKey) missing.push('the registration certificate (upload it)');
    if (missing.length) {
      throw new AppError(`Before submitting for verification, add: ${missing.join('; ')}`, 400, ErrorCode.VALIDATION_ERROR);
    }

    organization.verificationStatus = 'under_review';
    organization.submittedForVerificationAt = new Date();
    organization.set('verificationNotes', undefined);
    await this.save(organization, actor);
    logger.info({ actorUserId: actor.userId, organizationId: organization._id }, 'Organization submitted for verification');
    return organization;
  }

  /** Admin decision. Verifying lists the organization so doctors can find it. */
  async decideVerification(organization: IOrganization, decision: VerificationDecision, actor: Actor): Promise<IOrganization> {
    if (decision.status === 'verified' && !organization.registration?.establishmentRegistrationNumber) {
      throw new AppError(
        'An organization can only be verified once its establishment registration number is recorded',
        400,
        ErrorCode.VALIDATION_ERROR,
      );
    }

    const verified = decision.status === 'verified';
    organization.verificationStatus = decision.status;
    organization.set('verificationNotes', decision.notes);
    organization.set('verifiedAt', verified ? new Date() : undefined);
    organization.set('verifiedBy', verified ? actor.userId : undefined);
    organization.isListed = verified && organization.status === 'active';
    await this.save(organization, actor);
    logger.info({ actorUserId: actor.userId, organizationId: organization._id, status: decision.status }, 'Organization verification decided');
    await safeReconcileAvailabilityIssues({ organizationId: organization._id });
    return organization;
  }

  async changeStatus(organization: IOrganization, change: StatusChange, actor: Actor): Promise<IOrganization> {
    organization.status = change.status;
    organization.set('statusReason', change.status === 'active' ? undefined : change.reason);
    organization.isListed = change.status === 'active' && organization.verificationStatus === 'verified';
    await this.save(organization, actor);
    logger.info({ actorUserId: actor.userId, organizationId: organization._id, status: change.status }, 'Organization status changed');
    await safeReconcileAvailabilityIssues({ organizationId: organization._id });
    return organization;
  }

  // =========================================================================
  // Files
  // =========================================================================

  async setAsset(organization: IOrganization, slotName: OrganizationAssetSlot, file: Express.Multer.File, actor: Actor) {
    if (!actor.isAdmin) assertEditableByOwner(organization);
    const slot = ORGANIZATION_ASSET_SLOTS[slotName];
    assertFileAllowed(file, slot.policy);
    if ('requires' in slot && !organization.get(slot.requires)) {
      throw new AppError('Add the registration details before uploading the registration certificate', 400, ErrorCode.BAD_REQUEST);
    }

    const previous = assetOf(organization.get(slot.path));
    const asset = await uploadFor(organization, file, slotName);
    await this.saveWithNewAsset(organization, actor, asset, () => {
      organization.set(slot.path, asset);
      if (slotName === 'registration-certificate' && !actor.isAdmin) {
        requireReverification(organization, 'registration certificate changed');
      }
    });
    if (previous) await removeDetachedAssets(organization, [previous]);
    return organization;
  }

  async removeAsset(organization: IOrganization, slotName: OrganizationAssetSlot, actor: Actor) {
    if (!actor.isAdmin) assertEditableByOwner(organization);
    const slot = ORGANIZATION_ASSET_SLOTS[slotName];
    const previous = assetOf(organization.get(slot.path));
    if (!previous) throw new AppError('There is no file to remove', 404, ErrorCode.BAD_REQUEST);

    organization.set(slot.path, undefined);
    if (slotName === 'registration-certificate' && !actor.isAdmin) {
      requireReverification(organization, 'registration certificate removed');
    }
    await this.save(organization, actor);
    await removeDetachedAssets(organization, [previous]);
    return organization;
  }

  async setAccreditationCertificate(organization: IOrganization, itemId: string, file: Express.Multer.File, actor: Actor) {
    if (!actor.isAdmin) assertEditableByOwner(organization);
    assertFileAllowed(file, 'document');
    const accreditation = findAccreditation(organization, itemId);

    const previous = assetOf(accreditation.get('certificate'));
    const asset = await uploadFor(organization, file, 'accreditation-certificate');
    await this.saveWithNewAsset(organization, actor, asset, () => accreditation.set('certificate', asset));
    if (previous) await removeDetachedAssets(organization, [previous]);
    return organization;
  }

  async removeAccreditationCertificate(organization: IOrganization, itemId: string, actor: Actor) {
    if (!actor.isAdmin) assertEditableByOwner(organization);
    const accreditation = findAccreditation(organization, itemId);
    const previous = assetOf(accreditation.get('certificate'));
    if (!previous) throw new AppError('This accreditation has no certificate', 404, ErrorCode.BAD_REQUEST);

    accreditation.set('certificate', undefined);
    await this.save(organization, actor);
    await removeDetachedAssets(organization, [previous]);
    return organization;
  }

  async addPhoto(organization: IOrganization, file: Express.Multer.File, actor: Actor) {
    if (!actor.isAdmin) assertEditableByOwner(organization);
    assertFileAllowed(file, 'image');
    if (organization.photos.length >= LIMITS.photos) {
      throw new AppError(`An organization can have at most ${LIMITS.photos} photos`, 400, ErrorCode.BAD_REQUEST);
    }

    const asset = await uploadFor(organization, file, 'photo');
    await this.saveWithNewAsset(organization, actor, asset, () => organization.photos.push(asset));
    return organization;
  }

  async removePhoto(organization: IOrganization, photoIndex: number, actor: Actor) {
    if (!actor.isAdmin) assertEditableByOwner(organization);
    const previous = assetOf(organization.photos[photoIndex]);
    if (!previous) throw new AppError('Photo not found', 404, ErrorCode.BAD_REQUEST);

    organization.photos.splice(photoIndex, 1);
    await this.save(organization, actor);
    await removeDetachedAssets(organization, [previous]);
    return organization;
  }

  // =========================================================================
  // Internals
  // =========================================================================

  private async create(ownerUserId: string, input: OrganizationFields, actorUserId: string): Promise<IOrganization> {
    const owner = await User.findById(ownerUserId).select('role').lean();
    if (!owner) throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    if (owner.role !== USER_ROLES.DOCTOR) {
      throw new AppError('Organizations can only be owned by accounts with the doctor role', 400, ErrorCode.BAD_REQUEST);
    }
    const profile = await DoctorProfile.findOne({ userId: ownerUserId }).select('status').lean();
    if (!profile) {
      throw new AppError('A doctor profile is required before creating an organization', 400, ErrorCode.BAD_REQUEST);
    }
    if (profile.status !== 'active') {
      throw new AppError(`The doctor profile is ${profile.status}; organizations cannot be created`, 403, ErrorCode.FORBIDDEN);
    }
    if ((await Organization.countDocuments({ ownerUserId })) >= MAX_ORGANIZATIONS_PER_OWNER) {
      throw new AppError(`A doctor can own at most ${MAX_ORGANIZATIONS_PER_OWNER} organizations`, 400, ErrorCode.BAD_REQUEST);
    }

    const { isListed, slug, ...fields } = input;
    if (isListed) {
      throw new AppError('A new organization cannot be listed until an admin verifies it', 400, ErrorCode.BAD_REQUEST);
    }

    for (let attempt = 1; attempt <= CREATE_ATTEMPTS; attempt += 1) {
      const organizationCode = generateOrganizationCode();
      try {
        const organization = await Organization.create({
          ...fields,
          organizationCode,
          slug: slug ?? (await suggestSlug(input, organizationCode)),
          ownerUserId,
          managers: [{ userId: ownerUserId, role: 'owner', addedAt: new Date(), addedBy: actorUserId }],
          // Always starts unverified and unlisted; only an admin can verify it.
          verificationStatus: 'pending',
          isListed: false,
          status: 'active',
          createdBy: actorUserId,
          updatedBy: actorUserId,
        });
        logger.info({ actorUserId, ownerUserId, organizationId: organization._id }, 'Organization created');
        return organization;
      } catch (error) {
        const field = duplicateKeyField(error);
        const retryable = field === 'organizationCode' || (field === 'slug' && !slug);
        if (retryable && attempt < CREATE_ATTEMPTS) continue;
        throw mapPersistenceError(error);
      }
    }
    throw new AppError('Could not allocate an organization code, please retry', 500, ErrorCode.INTERNAL);
  }

  private async save(organization: IOrganization, actor: Actor): Promise<void> {
    organization.set('updatedBy', actor.userId);
    try {
      await organization.save();
    } catch (error) {
      throw mapPersistenceError(error);
    }
  }

  /** Applies a change that references a freshly uploaded file; removes the file again if saving fails. */
  private async saveWithNewAsset(organization: IOrganization, actor: Actor, asset: StoredAsset, apply: () => void) {
    try {
      apply();
      await this.save(organization, actor);
    } catch (error) {
      await deleteAsset(asset).catch(() => undefined);
      throw error;
    }
  }
}

/**
 * Removes every organization a user owns (with memberships and files).
 * Called when the user account itself is deleted.
 */
export async function deleteOrganizationsForOwner(userId: string, actorUserId: string): Promise<void> {
  const service = new OrganizationService();
  const organizations = await Organization.find({ ownerUserId: userId });
  for (const organization of organizations) {
    await service.remove(organization, { userId: actorUserId, isAdmin: true }, { force: true });
  }
}

// ===========================================================================
// Rules
// ===========================================================================

function assertEditableByOwner(organization: IOrganization): void {
  if (organization.status !== 'active') {
    throw new AppError(
      `This organization is ${organization.status} and cannot be changed. Please contact support.`,
      403,
      ErrorCode.FORBIDDEN,
    );
  }
}

function assertCanBeListed(organization: IOrganization): void {
  if (organization.status !== 'active' || organization.verificationStatus !== 'verified') {
    throw new AppError(
      'Only active organizations verified by an admin can be listed for doctors to find',
      400,
      ErrorCode.BAD_REQUEST,
    );
  }
}

/** What the admin checked when verifying, as one comparable string. */
function verifiedSnapshot(organization: IOrganization): string {
  const plain = organization.toObject() as Record<string, unknown>;
  const registration = (plain.registration ?? {}) as Record<string, unknown>;
  return JSON.stringify([
    ...VERIFIED_FIELDS.filter((field) => field !== 'registration').map((field) => plain[field] ?? null),
    ...VERIFIED_REGISTRATION_FIELDS.map((field) => registration[field] ?? null),
  ]);
}

/** Sends a submitted or verified organization back to `pending` and hides it from search. */
function requireReverification(organization: IOrganization, reason: string): void {
  if (!['verified', 'under_review'].includes(organization.verificationStatus)) return;
  organization.verificationStatus = 'pending';
  organization.set('verifiedAt', undefined);
  organization.set('verifiedBy', undefined);
  organization.set('submittedForVerificationAt', undefined);
  organization.set('verificationNotes', `Re-verification required: ${reason}`);
  organization.isListed = false;
}

// ===========================================================================
// Update helpers
// ===========================================================================

function clearField(organization: IOrganization, field: string): void {
  if (Array.isArray(organization.get(field))) organization.set(field, []);
  else if (CLEARED_VALUES[field]) organization.set(field, CLEARED_VALUES[field]());
  else organization.set(field, undefined);
}

/** The certificate is kept while the registration number stays the same; otherwise it is removed. */
function mergeRegistration(organization: IOrganization, input: Record<string, unknown> | null, detached: StoredAsset[]): void {
  const previous = organization.toObject().registration as Record<string, unknown> | undefined;
  const previousCertificate = assetOf(previous?.certificate);

  if (input === null) {
    if (previousCertificate) detached.push(previousCertificate);
    organization.set('registration', undefined);
    return;
  }

  const sameNumber = previous && sameValue(previous.establishmentRegistrationNumber, input.establishmentRegistrationNumber);
  if (previousCertificate && !sameNumber) detached.push(previousCertificate);
  organization.set('registration', {
    ...input,
    ...(previousCertificate && sameNumber ? { certificate: previousCertificate } : {}),
  });
}

/**
 * Replaces the accreditation list. Entries sent with an existing `_id` keep their uploaded
 * certificate; entries left out are removed together with their certificate.
 */
function mergeAccreditations(organization: IOrganization, incoming: Array<Record<string, unknown>>, detached: StoredAsset[]): void {
  const existing = (organization.get('accreditations') as Subdoc[]).map((entry) => entry.toObject() as Record<string, unknown>);
  const byId = new Map(existing.map((entry) => [String(entry._id), entry]));
  const kept = new Set<string>();

  const merged = incoming.map((entry) => {
    const { _id, ...fields } = entry;
    if (!_id) return fields;

    const id = String(_id);
    const previous = byId.get(id);
    if (!previous) throw new AppError(`Unknown accreditation entry id ${id}`, 400, ErrorCode.VALIDATION_ERROR);
    if (kept.has(id)) throw new AppError(`Duplicate accreditation entry id ${id}`, 400, ErrorCode.VALIDATION_ERROR);
    kept.add(id);
    return { _id: id, ...fields, ...(previous.certificate ? { certificate: previous.certificate } : {}) };
  });

  for (const entry of existing) {
    if (kept.has(String(entry._id))) continue;
    const certificate = assetOf(entry.certificate);
    if (certificate) detached.push(certificate);
  }
  organization.set('accreditations', merged);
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

function uploadFor(organization: IOrganization, file: Express.Multer.File, purpose: string): Promise<StoredAsset> {
  return uploadAsset({
    file,
    folder: `organizations/${String(organization._id)}/${purpose}`,
    visibility: 'private',
    filename: `${organization.organizationCode.toLowerCase()}-${purpose}`,
  });
}

function findAccreditation(organization: IOrganization, itemId: string): Subdoc {
  const item = (organization.get('accreditations') as mongoose.Types.DocumentArray<Subdoc>).id(itemId);
  if (!item) throw new AppError('Accreditation not found', 404, ErrorCode.BAD_REQUEST);
  return item;
}

function assetOf(value: unknown): StoredAsset | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const plain = typeof (value as { toObject?: unknown }).toObject === 'function'
    ? (value as { toObject(): unknown }).toObject()
    : value;
  return (plain as StoredAsset).storageKey ? (plain as StoredAsset) : undefined;
}

function allAssetsOf(organization: IOrganization): StoredAsset[] {
  const plain = organization.toObject() as Record<string, unknown>;
  const registration = plain.registration as Record<string, unknown> | undefined;
  const accreditations = (plain.accreditations ?? []) as Array<Record<string, unknown>>;
  return [
    plain.logo,
    plain.coverPhoto,
    registration?.certificate,
    ...((plain.photos ?? []) as unknown[]),
    ...accreditations.map((a) => a.certificate),
  ]
    .map(assetOf)
    .filter((asset): asset is StoredAsset => Boolean(asset));
}

async function removeDetachedAssets(organization: IOrganization, assets: StoredAsset[]): Promise<void> {
  if (!assets.length) return;
  await deleteAssets(assets).catch((error) =>
    logger.error({ error, organizationId: organization._id }, 'Replaced or removed organization files could not be deleted'),
  );
}

// ===========================================================================
// Misc helpers
// ===========================================================================

function generateOrganizationCode(): string {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (const byte of bytes) code += ORGANIZATION_CODE_ALPHABET[byte % ORGANIZATION_CODE_ALPHABET.length];
  return `ORG${code}`;
}

/** e.g. "city-heart-hospital-delhi"; a short suffix is added when that is taken. */
async function suggestSlug(input: OrganizationFields, organizationCode: string): Promise<string> {
  const base = slugify([input.name, input.address.city].join(' '), { lower: true, strict: true, trim: true }).slice(0, 120)
    || 'organization';
  const taken = await Organization.exists({ slug: base });
  return taken ? `${base}-${organizationCode.slice(3, 8).toLowerCase()}` : base;
}

function duplicateKeyField(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 11000) return undefined;
  const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
  return keyPattern ? Object.keys(keyPattern)[0] : 'unknown';
}

function mapPersistenceError(error: unknown): unknown {
  if (error instanceof mongoose.Error.VersionError) {
    return new AppError('This organization was changed by someone else. Reload it and try again.', 409, ErrorCode.DUPLICATE_ENTRY);
  }
  const messages: Record<string, string> = {
    slug: 'This organization URL (slug) is already taken',
    'registration.establishmentRegistrationNumber': 'This establishment registration number is already registered to another organization',
  };
  const field = duplicateKeyField(error);
  if (field === undefined) return error;
  return new AppError(messages[field] ?? 'Duplicate organization value', 409, ErrorCode.DUPLICATE_ENTRY);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
