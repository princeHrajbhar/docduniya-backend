import mongoose, { type PipelineStage } from 'mongoose';
import { logger } from '../../../config/Logger.js';
import { DoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { DoctorReview } from './doctorReview.model.js';

/**
 * Doctor rating maintenance.
 *
 * Normal path: incremental + atomic, O(1)
 *   Every review change sends only its *delta* (e.g. "-1 five-star, +1 three-star,
 *   -2 points"). The delta comes from values the service already holds in memory, so
 *   no reviews are read. MongoDB applies it with a single atomic update pipeline on
 *   the doctor document and derives the new average in the same write, so concurrent
 *   reviews never overwrite each other and every stored number is produced inside
 *   the database.
 *
 * Repair path: full recount, O(reviews)
 *   `recalculateDoctorRatings` rebuilds the summary from the reviews themselves
 *   (aggregation + $merge). It runs on a schedule and from the admin endpoint, and
 *   corrects any drift (for example a crash between saving a review and applying its
 *   delta). Requires MongoDB 4.4+.
 */

/** The part of a review that affects the rating; `undefined` = the review does not exist. */
export interface RatingState {
  rating: number;
  status: string;
}

const STAR_FIELDS = {
  5: 'fiveStar',
  4: 'fourStar',
  3: 'threeStar',
  2: 'twoStar',
  1: 'oneStar',
} as const;

type StarField = (typeof STAR_FIELDS)[keyof typeof STAR_FIELDS];
type Delta = { totalReviews: number; ratingSum: number } & Partial<Record<StarField, number>>;

const counts = (state?: RatingState): state is RatingState => state?.status === 'published';

/** What changes in the summary when a review goes from `before` to `after`. */
function deltaOf(before?: RatingState, after?: RatingState): Delta | null {
  const delta: Delta = { totalReviews: 0, ratingSum: 0 };
  const add = (state: RatingState, sign: 1 | -1) => {
    const star = STAR_FIELDS[state.rating as keyof typeof STAR_FIELDS];
    delta.totalReviews += sign;
    delta.ratingSum += sign * state.rating;
    if (star) delta[star] = (delta[star] ?? 0) + sign;
  };
  if (counts(before)) add(before, -1);
  if (counts(after)) add(after, 1);

  const changed = Object.values(delta).some((value) => value !== 0);
  return changed ? delta : null;
}

const current = (field: string) => ({ $ifNull: [`$ratingSummary.${field}`, 0] });

/** `field += amount`, never below zero (a later reconciliation fixes any drift). */
const shifted = (field: string, amount: number) => ({ $max: [0, { $add: [current(field), amount] }] });

/**
 * Applies one review change to the doctor's stored rating in a single atomic MongoDB
 * update. Costs one small write by `_id`; no review documents are read.
 */
export async function applyRatingChange(doctorId: unknown, before?: RatingState, after?: RatingState): Promise<void> {
  const delta = deltaOf(before, after);
  if (!delta) return;

  const counters = Object.fromEntries(
    Object.entries(delta).map(([field, amount]) => [`ratingSummary.${field}`, shifted(field, amount ?? 0)]),
  );

  await DoctorProfile.updateOne({ _id: doctorId }, [
    { $set: counters },
    {
      $set: {
        'ratingSummary.averageRating': {
          $cond: [
            { $gt: ['$ratingSummary.totalReviews', 0] },
            { $round: [{ $divide: ['$ratingSummary.ratingSum', '$ratingSummary.totalReviews'] }, 1] },
            0,
          ],
        },
        'ratingSummary.updatedAt': '$$NOW',
      },
    },
  ]).exec();
}

/**
 * Same as `applyRatingChange`, but never fails the caller's request: the review is
 * already saved, so a failed update is logged and repaired by the next reconciliation.
 */
export async function safeApplyRatingChange(doctorId: unknown, before?: RatingState, after?: RatingState): Promise<void> {
  await applyRatingChange(doctorId, before, after).catch((error) =>
    logger.error({ error, doctorId: String(doctorId) }, 'Doctor rating delta could not be applied; reconciliation will repair it'),
  );
}

// ---------------------------------------------------------------------------
// Full recount (reconciliation)
// ---------------------------------------------------------------------------

/** Number of reviews with exactly `star` stars, taken from the per-star groups. */
const countFor = (star: number) => ({
  $sum: {
    $map: {
      input: { $filter: { input: '$byStar', as: 'group', cond: { $eq: ['$$group._id', star] } } },
      as: 'group',
      in: '$$group.count',
    },
  },
});

function recountPipeline(match: Record<string, unknown>): PipelineStage[] {
  return [
    { $match: match },
    { $project: { _id: 1 } },
    {
      $lookup: {
        from: DoctorReview.collection.name,
        let: { doctorId: '$_id' },
        pipeline: [
          { $match: { $expr: { $and: [{ $eq: ['$doctorId', '$$doctorId'] }, { $eq: ['$status', 'published'] }] } } },
          { $group: { _id: '$rating', count: { $sum: 1 } } },
        ],
        as: 'byStar',
      },
    },
    {
      $set: {
        totalReviews: { $sum: '$byStar.count' },
        ratingSum: { $sum: { $map: { input: '$byStar', as: 'group', in: { $multiply: ['$$group._id', '$$group.count'] } } } },
      },
    },
    {
      $project: {
        _id: 1,
        ratingSummary: {
          averageRating: {
            $cond: [{ $gt: ['$totalReviews', 0] }, { $round: [{ $divide: ['$ratingSum', '$totalReviews'] }, 1] }, 0],
          },
          totalReviews: '$totalReviews',
          ratingSum: '$ratingSum',
          ...Object.fromEntries(Object.entries(STAR_FIELDS).map(([star, field]) => [field, countFor(Number(star))])),
          updatedAt: '$$NOW',
        },
      },
    },
    { $merge: { into: DoctorProfile.collection.name, on: '_id', whenMatched: 'merge', whenNotMatched: 'discard' } },
  ];
}

const toObjectId = (value: unknown) =>
  value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value));

/** Rebuilds the rating of the given doctors (all doctors when omitted) from their reviews. */
export async function recalculateDoctorRatings(doctorIds?: unknown[]): Promise<void> {
  if (doctorIds && doctorIds.length === 0) return;
  const match = doctorIds ? { _id: { $in: [...new Set(doctorIds.map(String))].map(toObjectId) } } : {};
  await DoctorProfile.aggregate(recountPipeline(match)).exec();
}

/** Recount that never fails the caller (used after bulk deletions). */
export async function safeRecalculateDoctorRatings(doctorIds: unknown[]): Promise<void> {
  await recalculateDoctorRatings(doctorIds).catch((error) =>
    logger.error({ error, doctorIds: doctorIds.map(String) }, 'Doctor ratings could not be recalculated'),
  );
}
