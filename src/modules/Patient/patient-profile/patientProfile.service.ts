import crypto from 'node:crypto';
import mongoose, { type FilterQuery, type SortOrder } from 'mongoose';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { deleteAsset, getAssetUrl, uploadAsset, type StoredAsset } from '../../file-manager/index.js';
import { USER_ROLES, User } from '../../auth/auth.model.js';
import { deleteReviewsForPatientProfile } from '../../doctor/doctor-review/doctorReview.service.js';
import { cancelUpcomingAppointments } from '../../doctor/appointment/appointment.availability.js';
import { deleteDiagnosesForPatient } from '../patient-diagnosis/patientDiagnosis.service.js';
import { PatientProfile, type IPatientProfile } from './patientProfile.model.js';
import type {
  AdminCreatePatientProfileInput,
  AdminUpdatePatientProfileInput,
  CreatePatientProfileInput,
  PatientProfileListQuery,
  UpdatePatientProfileInput,
} from './patientProfile.validation.js';

type ProfileChanges = UpdatePatientProfileInput | AdminUpdatePatientProfileInput;
type ProfileFields = CreatePatientProfileInput | Omit<AdminCreatePatientProfileInput, 'userId'>;

const PATIENT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no 0/O/1/I
const PATIENT_CODE_ATTEMPTS = 5;
const PHOTO_URL_TTL_SECONDS = 900;
const USER_SUMMARY_FIELDS = 'email role isVerified isActive';

/** Value a field returns to when the client clears it with `null`. */
const CLEARED_VALUES: Record<string, () => unknown> = {
  bloodGroup: () => 'unknown',
  communicationPreferences: () => ({}),
  consent: () => ({ dataSharingWithDoctors: false, marketingCommunications: false, updatedAt: new Date() }),
};

/** Fields that count towards the profile-completion percentage. */
const COMPLETION_CHECKS: Array<[string, (p: IPatientProfile) => boolean]> = [
  ['firstName', (p) => Boolean(p.firstName)],
  ['lastName', (p) => Boolean(p.lastName)],
  ['gender', (p) => Boolean(p.gender)],
  ['dateOfBirth', (p) => Boolean(p.dateOfBirth)],
  ['bloodGroup', (p) => Boolean(p.bloodGroup) && p.bloodGroup !== 'unknown'],
  ['maritalStatus', (p) => Boolean(p.maritalStatus)],
  ['preferredLanguage', (p) => Boolean(p.preferredLanguage)],
  ['profilePhoto', (p) => Boolean(p.profilePhoto?.storageKey)],
  ['phone', (p) => Boolean(p.phone)],
  ['email', (p) => Boolean(p.email)],
  ['address', (p) => Boolean(p.address?.line1)],
  ['abha', (p) => Boolean(p.abha?.number || p.abha?.address)],
  ['heightCm', (p) => p.heightCm != null],
  ['weightKg', (p) => p.weightKg != null],
  ['lifestyle', (p) => Boolean(p.lifestyle && Object.keys(p.lifestyle).length > 0)],
  ['emergencyContacts', (p) => (p.emergencyContacts?.length ?? 0) > 0],
];

export class PatientProfileService {
  // =========================================================================
  // Patient: own profile
  // =========================================================================

  async createOwn(userId: string, input: CreatePatientProfileInput): Promise<IPatientProfile> {
    return this.create(userId, input, userId);
  }

  async getOwn(userId: string): Promise<IPatientProfile> {
    const profile = await PatientProfile.findOne({ userId }).populate('userId', USER_SUMMARY_FIELDS);
    if (!profile) {
      throw new AppError('You have not created your patient profile yet', 404, ErrorCode.BAD_REQUEST);
    }
    return profile;
  }

  async updateOwn(userId: string, changes: UpdatePatientProfileInput): Promise<IPatientProfile> {
    const profile = await this.getOwn(userId);
    assertEditableByPatient(profile);
    return this.applyChanges(profile, changes, userId);
  }

  async setOwnPhoto(userId: string, file: Express.Multer.File): Promise<IPatientProfile> {
    const profile = await this.getOwn(userId);
    assertEditableByPatient(profile);
    return this.replacePhoto(profile, file, userId);
  }

  async removeOwnPhoto(userId: string): Promise<IPatientProfile> {
    const profile = await this.getOwn(userId);
    assertEditableByPatient(profile);
    return this.clearPhoto(profile, userId);
  }

  // =========================================================================
  // Admin / super-admin: any profile
  // =========================================================================

  async list(query: PatientProfileListQuery) {
    const filter: FilterQuery<IPatientProfile> = {};
    if (query.gender) filter.gender = query.gender;
    if (query.bloodGroup) filter.bloodGroup = query.bloodGroup;
    if (query.status) filter.status = query.status;
    if (query.city) filter['address.city'] = new RegExp(`^${escapeRegExp(query.city)}$`, 'i');
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      filter.$or = [
        { patientCode: search },
        { firstName: search },
        { middleName: search },
        { lastName: search },
        { phone: search },
        { email: search },
      ];
    }

    const direction: SortOrder = query.sortOrder === 'asc' ? 1 : -1;
    const skip = (query.page - 1) * query.limit;
    const [profiles, total] = await Promise.all([
      PatientProfile.find(filter)
        .sort({ [query.sortBy]: direction, _id: direction })
        .skip(skip)
        .limit(query.limit)
        .populate('userId', USER_SUMMARY_FIELDS)
        .exec(),
      PatientProfile.countDocuments(filter),
    ]);
    return { profiles, total };
  }

  async getById(id: string): Promise<IPatientProfile> {
    const profile = await PatientProfile.findById(id).populate('userId', USER_SUMMARY_FIELDS);
    if (!profile) throw new AppError('Patient profile not found', 404, ErrorCode.BAD_REQUEST);
    return profile;
  }

  async createForUser(input: AdminCreatePatientProfileInput, actorUserId: string): Promise<IPatientProfile> {
    const { userId, ...fields } = input;
    return this.create(userId, fields, actorUserId);
  }

  async updateById(id: string, changes: AdminUpdatePatientProfileInput, actorUserId: string): Promise<IPatientProfile> {
    return this.applyChanges(await this.getById(id), changes, actorUserId);
  }

  async deleteById(id: string, actorUserId: string): Promise<void> {
    await this.removeProfile(await this.getById(id), actorUserId);
  }

  async setPhotoById(id: string, file: Express.Multer.File, actorUserId: string): Promise<IPatientProfile> {
    return this.replacePhoto(await this.getById(id), file, actorUserId);
  }

  async removePhotoById(id: string, actorUserId: string): Promise<IPatientProfile> {
    return this.clearPhoto(await this.getById(id), actorUserId);
  }

  // =========================================================================
  // Shared
  // =========================================================================

  async removeProfile(profile: IPatientProfile, actorUserId: string): Promise<void> {
    const photo = storedPhoto(profile);
    await PatientProfile.deleteOne({ _id: profile._id });
    await deleteReviewsForPatientProfile(profile._id);
    await cancelUpcomingAppointments({ patientId: profile._id }, 'patient_request', 'Patient profile deleted');
    await deleteDiagnosesForPatient(profile._id);
    if (photo) {
      await deleteAsset(photo).catch((error) =>
        logger.error({ error, patientProfileId: profile._id }, 'Patient profile deleted but its photo could not be removed'),
      );
    }
    logger.info({ actorUserId, patientProfileId: profile._id }, 'Patient profile deleted');
  }

  /** Response shape: the stored profile plus a signed photo URL and derived values. */
  async present(profile: IPatientProfile) {
    const { __v: _version, ...plain } = profile.toObject() as Record<string, unknown>;
    const photo = storedPhoto(profile);
    const missing = COMPLETION_CHECKS.filter(([, check]) => !check(profile)).map(([field]) => field);

    return {
      ...plain,
      id: String(profile._id),
      profilePhoto: photo
        ? { ...photo, url: await getAssetUrl(photo, { expiresInSeconds: PHOTO_URL_TTL_SECONDS }) }
        : null,
      fullName: [profile.firstName, profile.middleName, profile.lastName].filter(Boolean).join(' '),
      age: ageInYears(profile.dateOfBirth),
      bmi: bodyMassIndex(profile.heightCm, profile.weightKg),
      profileCompletion: {
        percentage: Math.round(((COMPLETION_CHECKS.length - missing.length) / COMPLETION_CHECKS.length) * 100),
        missingFields: missing,
      },
    };
  }

  // =========================================================================
  // Internals
  // =========================================================================

  private async create(userId: string, input: ProfileFields, actorUserId: string): Promise<IPatientProfile> {
    const owner = await User.findById(userId).select('role').lean();
    if (!owner) throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    if (owner.role !== USER_ROLES.PATIENT) {
      throw new AppError('Patient profiles can only be created for accounts with the patient role', 400, ErrorCode.BAD_REQUEST);
    }
    if (await PatientProfile.exists({ userId })) {
      throw new AppError('A patient profile already exists for this account', 409, ErrorCode.DUPLICATE_ENTRY);
    }

    const consent = input.consent ? { ...input.consent, updatedAt: new Date() } : undefined;

    for (let attempt = 1; attempt <= PATIENT_CODE_ATTEMPTS; attempt += 1) {
      try {
        const profile = await PatientProfile.create({
          ...input,
          ...(consent ? { consent } : {}),
          userId,
          patientCode: generatePatientCode(),
          createdBy: actorUserId,
          updatedBy: actorUserId,
        });
        logger.info({ actorUserId, userId, patientProfileId: profile._id }, 'Patient profile created');
        return profile.populate('userId', USER_SUMMARY_FIELDS);
      } catch (error) {
        if (duplicateKeyField(error) === 'patientCode' && attempt < PATIENT_CODE_ATTEMPTS) continue;
        throw mapPersistenceError(error);
      }
    }
    throw new AppError('Could not allocate a patient code, please retry', 500, ErrorCode.INTERNAL);
  }

  private async applyChanges(
    profile: IPatientProfile,
    changes: ProfileChanges,
    actorUserId: string,
  ): Promise<IPatientProfile> {
    for (const [field, value] of Object.entries(changes)) {
      if (value === undefined) continue;

      if (value === null) {
        if (Array.isArray(profile.get(field))) profile.set(field, []);
        else if (CLEARED_VALUES[field]) profile.set(field, CLEARED_VALUES[field]());
        else profile.set(field, undefined);
        continue;
      }

      profile.set(field, field === 'consent' ? { ...(value as object), updatedAt: new Date() } : value);
    }

    profile.set('updatedBy', actorUserId);
    await this.save(profile);
    logger.info({ actorUserId, patientProfileId: profile._id, fields: Object.keys(changes) }, 'Patient profile updated');
    return profile;
  }

  private async replacePhoto(
    profile: IPatientProfile,
    file: Express.Multer.File,
    actorUserId: string,
  ): Promise<IPatientProfile> {
    const previous = storedPhoto(profile);
    const asset = await uploadAsset({
      file,
      folder: `patients/${ownerId(profile)}/profile-photo`,
      visibility: 'private',
      filename: `patient-${profile.patientCode.toLowerCase()}-photo`,
    });

    try {
      profile.set('profilePhoto', asset);
      profile.set('updatedBy', actorUserId);
      await this.save(profile);
    } catch (error) {
      await deleteAsset(asset).catch(() => undefined);
      throw error;
    }

    if (previous) {
      await deleteAsset(previous).catch((error) =>
        logger.error({ error, patientProfileId: profile._id }, 'Old patient photo could not be deleted'),
      );
    }
    return profile;
  }

  private async clearPhoto(profile: IPatientProfile, actorUserId: string): Promise<IPatientProfile> {
    const previous = storedPhoto(profile);
    if (!previous) throw new AppError('This profile has no photo', 404, ErrorCode.BAD_REQUEST);

    profile.set('profilePhoto', undefined);
    profile.set('updatedBy', actorUserId);
    await this.save(profile);
    await deleteAsset(previous).catch((error) =>
      logger.error({ error, patientProfileId: profile._id }, 'Removed patient photo could not be deleted from storage'),
    );
    return profile;
  }

  private async save(profile: IPatientProfile): Promise<void> {
    try {
      await profile.save();
    } catch (error) {
      throw mapPersistenceError(error);
    }
  }
}

/**
 * Removes the patient profile (and its stored photo) owned by a user.
 * Called when the user account itself is deleted.
 */
export async function deletePatientProfileForUser(userId: string, actorUserId: string): Promise<void> {
  const profile = await PatientProfile.findOne({ userId });
  if (profile) await new PatientProfileService().removeProfile(profile, actorUserId);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function assertEditableByPatient(profile: IPatientProfile): void {
  if (profile.status === 'inactive') {
    throw new AppError(
      'Your patient profile has been deactivated and cannot be changed. Please contact support.',
      403,
      ErrorCode.FORBIDDEN,
    );
  }
}

function storedPhoto(profile: IPatientProfile): StoredAsset | undefined {
  const photo = profile.toObject().profilePhoto as StoredAsset | undefined;
  return photo?.storageKey ? photo : undefined;
}

/** userId may be a raw ObjectId or a populated user document. */
function ownerId(profile: IPatientProfile): string {
  const value = profile.userId as unknown as { _id?: unknown };
  return String(value?._id ?? profile.userId);
}

function generatePatientCode(): string {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (const byte of bytes) code += PATIENT_CODE_ALPHABET[byte % PATIENT_CODE_ALPHABET.length];
  return `PT${code}`;
}

function ageInYears(dateOfBirth?: Date): number | null {
  if (!dateOfBirth) return null;
  const now = new Date();
  let age = now.getFullYear() - dateOfBirth.getFullYear();
  const beforeBirthday =
    now.getMonth() < dateOfBirth.getMonth() ||
    (now.getMonth() === dateOfBirth.getMonth() && now.getDate() < dateOfBirth.getDate());
  if (beforeBirthday) age -= 1;
  return Math.max(age, 0);
}

function bodyMassIndex(heightCm?: number, weightKg?: number): number | null {
  if (!heightCm || !weightKg) return null;
  const metres = heightCm / 100;
  return Math.round((weightKg / (metres * metres)) * 10) / 10;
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
  switch (duplicateKeyField(error)) {
    case undefined:
      return error;
    case 'userId':
      return new AppError('A patient profile already exists for this account', 409, ErrorCode.DUPLICATE_ENTRY);
    case 'abha.number':
      return new AppError('This ABHA number is already linked to another patient profile', 409, ErrorCode.DUPLICATE_ENTRY);
    default:
      return new AppError('Duplicate patient profile value', 409, ErrorCode.DUPLICATE_ENTRY);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
