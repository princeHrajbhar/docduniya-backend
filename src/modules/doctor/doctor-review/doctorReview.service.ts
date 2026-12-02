import mongoose, { type FilterQuery, type SortOrder } from 'mongoose';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { DoctorProfile, type DoctorRatingSummary } from '../doctor-profile/doctorProfile.model.js';
import { PatientProfile } from '../../Patient/patient-profile/patientProfile.model.js';
import { DoctorReview, type IDoctorReview } from './doctorReview.model.js';
import {
  recalculateDoctorRatings,
  safeApplyRatingChange,
  safeRecalculateDoctorRatings,
  type RatingState,
} from './doctorReview.rating.js';
import { DOCTOR_NAME_FIELDS, PATIENT_NAME_FIELDS, type ReviewActor } from './doctorReview.types.js';
import type {
  AdminReviewsQuery,
  CreateReviewInput,
  DoctorReviewsQuery,
  ModerationInput,
  MyReviewsQuery,
  ReceivedReviewsQuery,
  UpdateReviewInput,
} from './doctorReview.validation.js';

type ReviewQuery = ReturnType<typeof DoctorReview.find> | ReturnType<typeof DoctorReview.findOne>;

/** Loads the names shown next to a review (reviewed doctor and reviewing patient). */
function withNames<Q extends ReviewQuery>(query: Q): Q {
  return query.populate('doctorId', DOCTOR_NAME_FIELDS).populate('patientId', PATIENT_NAME_FIELDS) as Q;
}

function paginate(page: number, limit: number) {
  return { skip: (page - 1) * limit, limit };
}

/** The part of a review that affects the doctor's rating. */
function ratingStateOf(review: Pick<IDoctorReview, 'rating' | 'status'>): RatingState {
  return { rating: review.rating, status: review.status };
}

/** The reviewed doctor's id, whether `doctorId` is populated or not. */
function doctorIdOf(review: IDoctorReview): string {
  const value = review.doctorId as unknown as { _id?: unknown };
  return String(value?._id ?? review.doctorId);
}

export class DoctorReviewService {
  // =========================================================================
  // Patient: own reviews
  // =========================================================================

  async create(actor: ReviewActor, input: CreateReviewInput): Promise<IDoctorReview> {
    const patientId = await activePatientProfileId(actor);

    const doctor = await DoctorProfile.findById(input.doctorId).select('status').lean();
    if (!doctor) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);
    if (doctor.status !== 'active') {
      throw new AppError('This doctor is not accepting reviews right now', 400, ErrorCode.BAD_REQUEST);
    }
    if (await DoctorReview.exists({ doctorId: doctor._id, patientId })) {
      throw new AppError('You have already reviewed this doctor. Edit your review instead.', 409, ErrorCode.DUPLICATE_ENTRY);
    }

    let created: IDoctorReview;
    try {
      created = await DoctorReview.create({ ...input, doctorId: doctor._id, patientId, reviewerUserId: actor.userId });
    } catch (error) {
      throw mapPersistenceError(error);
    }
    const reviewId = String(created._id);

    await safeApplyRatingChange(doctor._id, undefined, ratingStateOf(created));
    logger.info({ actorUserId: actor.userId, reviewId, doctorId: doctor._id, rating: input.rating }, 'Doctor review created');
    return this.loadById(reviewId);
  }

  async listMine(actor: ReviewActor, query: MyReviewsQuery) {
    const filter = { reviewerUserId: actor.userId };
    const { skip, limit } = paginate(query.page, query.limit);
    const [reviews, total] = await Promise.all([
      withNames(DoctorReview.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit)).exec(),
      DoctorReview.countDocuments(filter),
    ]);
    return { reviews, total };
  }

  async getMine(actor: ReviewActor, id: string): Promise<IDoctorReview> {
    const review = await withNames(DoctorReview.findOne({ _id: id, reviewerUserId: actor.userId })).exec();
    if (!review) throw new AppError('Review not found', 404, ErrorCode.BAD_REQUEST);
    return review;
  }

  async updateMine(actor: ReviewActor, id: string, changes: UpdateReviewInput): Promise<IDoctorReview> {
    const review = await this.getMine(actor, id);
    await activePatientProfileId(actor);
    if (review.status === 'removed') {
      throw new AppError('This review was removed by a moderator and can no longer be edited', 403, ErrorCode.FORBIDDEN);
    }
    const before = ratingStateOf(review);
    applyChanges(review, changes);
    review.editedAt = new Date();
    await save(review);
    await safeApplyRatingChange(doctorIdOf(review), before, ratingStateOf(review));
    logger.info({ actorUserId: actor.userId, reviewId: review._id, fields: Object.keys(changes) }, 'Doctor review edited');
    return review;
  }

  async deleteMine(actor: ReviewActor, id: string): Promise<void> {
    const review = await this.getMine(actor, id);
    await deleteAndUnrate(review);
    logger.info({ actorUserId: actor.userId, reviewId: review._id }, 'Doctor review deleted by its author');
  }

  // =========================================================================
  // Any signed-in user: a doctor's published reviews
  // =========================================================================

  async listForDoctor(doctorId: string, query: DoctorReviewsQuery) {
    const summary = await this.summaryForDoctor(doctorId);

    const filter: FilterQuery<IDoctorReview> = { doctorId, status: 'published' };
    if (query.rating) filter.rating = query.rating;
    if (query.withComment) filter.comment = { $exists: true, $ne: '' };

    const direction: SortOrder = query.sortOrder === 'asc' ? 1 : -1;
    const { skip, limit } = paginate(query.page, query.limit);
    const [reviews, total] = await Promise.all([
      withNames(
        DoctorReview.find(filter).sort({ [query.sortBy]: direction, createdAt: -1, _id: -1 }).skip(skip).limit(limit),
      ).exec(),
      DoctorReview.countDocuments(filter),
    ]);
    return { reviews, total, summary };
  }

  /** The rating stored on the doctor profile (calculated by MongoDB, not here). */
  async summaryForDoctor(doctorId: string): Promise<DoctorRatingSummary | undefined> {
    const doctor = await DoctorProfile.findById(doctorId).select('ratingSummary').lean();
    if (!doctor) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);
    return doctor.ratingSummary;
  }

  // =========================================================================
  // Doctor: reviews about their own profile (read + reply only, never delete)
  // =========================================================================

  async listReceived(actor: ReviewActor, query: ReceivedReviewsQuery) {
    const doctorId = await ownDoctorProfileId(actor);
    const filter: FilterQuery<IDoctorReview> = { doctorId };
    if (query.status) filter.status = query.status;
    if (query.hasReply !== undefined) filter.doctorReply = { $exists: query.hasReply };

    const { skip, limit } = paginate(query.page, query.limit);
    const [reviews, total, summary] = await Promise.all([
      withNames(DoctorReview.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit)).exec(),
      DoctorReview.countDocuments(filter),
      this.summaryForDoctor(String(doctorId)),
    ]);
    return { reviews, total, summary };
  }

  async reply(actor: ReviewActor, id: string, text: string): Promise<IDoctorReview> {
    const review = await this.getReceived(actor, id);
    if (review.status === 'removed') {
      throw new AppError('You cannot reply to a review that was removed', 400, ErrorCode.BAD_REQUEST);
    }
    const now = new Date();
    review.set('doctorReply', review.doctorReply
      ? { text, repliedAt: review.doctorReply.repliedAt, updatedAt: now }
      : { text, repliedAt: now });
    await save(review);
    logger.info({ actorUserId: actor.userId, reviewId: review._id }, 'Doctor replied to a review');
    return review;
  }

  /** Removes only the doctor's own reply; the patient's review and rating stay untouched. */
  async deleteReply(actor: ReviewActor, id: string): Promise<IDoctorReview> {
    return removeReply(await this.getReceived(actor, id));
  }

  private async getReceived(actor: ReviewActor, id: string): Promise<IDoctorReview> {
    const doctorId = await ownDoctorProfileId(actor);
    const review = await withNames(DoctorReview.findOne({ _id: id, doctorId })).exec();
    if (!review) throw new AppError('Review not found', 404, ErrorCode.BAD_REQUEST);
    return review;
  }

  // =========================================================================
  // Admin / super-admin: every review
  // =========================================================================

  async adminList(query: AdminReviewsQuery) {
    const filter: FilterQuery<IDoctorReview> = {};
    if (query.doctorId) filter.doctorId = query.doctorId;
    if (query.patientId) filter.patientId = query.patientId;
    if (query.reviewerUserId) filter.reviewerUserId = query.reviewerUserId;
    if (query.status) filter.status = query.status;
    if (query.rating) {
      filter.rating = query.rating;
    } else if (query.minRating || query.maxRating) {
      filter.rating = {
        ...(query.minRating ? { $gte: query.minRating } : {}),
        ...(query.maxRating ? { $lte: query.maxRating } : {}),
      };
    }
    if (query.hasReply !== undefined) filter.doctorReply = { $exists: query.hasReply };
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      filter.$or = [{ comment: search }, { 'doctorReply.text': search }, { moderationReason: search }];
    }

    const direction: SortOrder = query.sortOrder === 'asc' ? 1 : -1;
    const { skip, limit } = paginate(query.page, query.limit);
    const [reviews, total] = await Promise.all([
      withNames(DoctorReview.find(filter).sort({ [query.sortBy]: direction, _id: direction }).skip(skip).limit(limit)).exec(),
      DoctorReview.countDocuments(filter),
    ]);
    return { reviews, total };
  }

  async loadById(id: string): Promise<IDoctorReview> {
    const review = await withNames(DoctorReview.findById(id)).exec();
    if (!review) throw new AppError('Review not found', 404, ErrorCode.BAD_REQUEST);
    return review;
  }

  async adminUpdate(id: string, changes: UpdateReviewInput, actor: ReviewActor): Promise<IDoctorReview> {
    const review = await this.loadById(id);
    const before = ratingStateOf(review);
    applyChanges(review, changes);
    stampModeration(review, actor);
    await save(review);
    await safeApplyRatingChange(doctorIdOf(review), before, ratingStateOf(review));
    logger.info({ actorUserId: actor.userId, reviewId: review._id, fields: Object.keys(changes) }, 'Doctor review edited by admin');
    return review;
  }

  async moderate(id: string, input: ModerationInput, actor: ReviewActor): Promise<IDoctorReview> {
    const review = await this.loadById(id);
    const before = ratingStateOf(review);
    review.status = input.status;
    review.set('moderationReason', input.status === 'published' ? undefined : input.reason);
    stampModeration(review, actor);
    await save(review);
    // Only published reviews count towards the rating.
    await safeApplyRatingChange(doctorIdOf(review), before, ratingStateOf(review));
    logger.info({ actorUserId: actor.userId, reviewId: review._id, status: input.status }, 'Doctor review moderated');
    return review;
  }

  async adminDeleteReply(id: string, actor: ReviewActor): Promise<IDoctorReview> {
    const review = await this.loadById(id);
    stampModeration(review, actor);
    return removeReply(review);
  }

  async adminDelete(id: string, actor: ReviewActor): Promise<void> {
    const review = await this.loadById(id);
    await deleteAndUnrate(review);
    logger.info({ actorUserId: actor.userId, reviewId: review._id }, 'Doctor review deleted by admin');
  }

  /** Rebuilds every doctor's rating from scratch inside MongoDB (repair / migration tool). */
  async recalculateAllRatings(actor: ReviewActor): Promise<{ doctors: number }> {
    await recalculateDoctorRatings();
    const doctors = await DoctorProfile.estimatedDocumentCount();
    logger.info({ actorUserId: actor.userId, doctors }, 'All doctor ratings recalculated');
    return { doctors };
  }
}

// ===========================================================================
// Cleanup hooks (called when profiles are deleted)
// ===========================================================================

/** Reviews about a deleted doctor. */
export async function deleteReviewsForDoctorProfile(doctorProfileId: unknown): Promise<void> {
  const result = await DoctorReview.deleteMany({ doctorId: doctorProfileId });
  if (result.deletedCount) logger.info({ doctorProfileId, deleted: result.deletedCount }, 'Doctor reviews removed with profile');
}

/** Reviews a deleted patient wrote; the affected doctors' ratings are recalculated. */
export async function deleteReviewsForPatientProfile(patientProfileId: unknown): Promise<void> {
  const doctorIds = await DoctorReview.distinct('doctorId', { patientId: patientProfileId });
  if (!doctorIds.length) return;
  const result = await DoctorReview.deleteMany({ patientId: patientProfileId });
  // Rare bulk event: a recount of just the affected doctors is simpler than per-review deltas.
  await safeRecalculateDoctorRatings(doctorIds);
  logger.info({ patientProfileId, deleted: result.deletedCount }, 'Patient reviews removed with profile');
}

// ===========================================================================
// Helpers
// ===========================================================================

/** Only patients with an active profile write or edit reviews. */
async function activePatientProfileId(actor: ReviewActor) {
  if (actor.role !== USER_ROLES.PATIENT) {
    throw new AppError('Only patients can review doctors', 403, ErrorCode.FORBIDDEN);
  }
  const patient = await PatientProfile.findOne({ userId: actor.userId }).select('status').lean();
  if (!patient) throw new AppError('Create your patient profile before writing reviews', 400, ErrorCode.BAD_REQUEST);
  if (patient.status !== 'active') {
    throw new AppError('Your patient profile is inactive, so you cannot write reviews', 403, ErrorCode.FORBIDDEN);
  }
  return patient._id;
}

async function ownDoctorProfileId(actor: ReviewActor) {
  const doctor = await DoctorProfile.findOne({ userId: actor.userId }).select('_id').lean();
  if (!doctor) throw new AppError('You have not created your doctor profile yet', 404, ErrorCode.BAD_REQUEST);
  return doctor._id;
}

/**
 * Deletes a review and takes it out of the doctor's rating. `findOneAndDelete` returns
 * the review only to the request that actually deleted it, so a double delete can
 * never subtract twice.
 */
async function deleteAndUnrate(review: IDoctorReview): Promise<void> {
  const deleted = await DoctorReview.findOneAndDelete({ _id: review._id }).select('doctorId rating status').lean();
  if (deleted) await safeApplyRatingChange(deleted.doctorId, ratingStateOf(deleted), undefined);
}

const CLEARABLE_FIELDS = new Set(['comment', 'visitDate', 'consultationMode']);

function applyChanges(review: IDoctorReview, changes: UpdateReviewInput): void {
  for (const [field, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if (value === null && CLEARABLE_FIELDS.has(field)) review.set(field, undefined);
    else review.set(field, value);
  }
}

function stampModeration(review: IDoctorReview, actor: ReviewActor): void {
  review.set('moderatedBy', actor.userId);
  review.moderatedAt = new Date();
}

async function removeReply(review: IDoctorReview): Promise<IDoctorReview> {
  if (!review.doctorReply) throw new AppError('This review has no reply', 404, ErrorCode.BAD_REQUEST);
  review.set('doctorReply', undefined);
  await save(review);
  return review;
}

async function save(review: IDoctorReview): Promise<void> {
  try {
    await review.save();
  } catch (error) {
    throw mapPersistenceError(error);
  }
}

function mapPersistenceError(error: unknown): unknown {
  if (error instanceof mongoose.Error.VersionError) {
    return new AppError('This review was changed by someone else. Reload it and try again.', 409, ErrorCode.DUPLICATE_ENTRY);
  }
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000) {
    const keys = Object.keys((error as { keyPattern?: Record<string, unknown> }).keyPattern ?? {});
    return new AppError(
      keys.includes('appointmentId')
        ? 'This appointment has already been reviewed'
        : 'You have already reviewed this doctor. Edit your review instead.',
      409,
      ErrorCode.DUPLICATE_ENTRY,
    );
  }
  return error;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
