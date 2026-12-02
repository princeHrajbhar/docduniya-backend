import { z } from 'zod';
import { CONSULTATION_MODES } from '../doctor-profile/doctorProfile.model.js';
import {
  COMMENT_MAX_LENGTH,
  MAX_RATING,
  MIN_RATING,
  REPLY_MAX_LENGTH,
  REVIEW_STATUSES,
} from './doctorReview.model.js';

// ---------------------------------------------------------------------------
// Field builders
// ---------------------------------------------------------------------------

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');

const rating = z
  .number({ error: `Rating must be a number from ${MIN_RATING} to ${MAX_RATING}` })
  .int('Rating must be a whole number of stars')
  .min(MIN_RATING, `Rating must be at least ${MIN_RATING} star`)
  .max(MAX_RATING, `Rating cannot be more than ${MAX_RATING} stars`);

const comment = z.string().trim().min(1, 'Comment cannot be empty').max(COMMENT_MAX_LENGTH);

const visitDate = z.coerce
  .date({ error: 'Invalid date' })
  .refine((value) => value.getTime() <= Date.now(), 'Visit date cannot be in the future');

const consultationMode = z.enum(CONSULTATION_MODES);

const queryBoolean = z.enum(['true', 'false']).transform((value) => value === 'true');

const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);

const notEmpty = (value: Record<string, unknown>) => Object.keys(value).length > 0;

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

/** POST /: a patient reviews a doctor. */
export const createReviewSchema = z
  .object({
    doctorId: objectId,
    rating,
    comment: comment.optional(),
    isAnonymous: z.boolean().default(false),
    visitDate: visitDate.optional(),
    consultationMode: consultationMode.optional(),
  })
  .strict();

/** PATCH /mine/:id and PATCH /admin/:id: only the fields sent change; `null` clears an optional one. */
export const updateReviewSchema = z
  .object({
    rating: rating.optional(),
    comment: comment.nullable().optional(),
    isAnonymous: z.boolean().optional(),
    visitDate: visitDate.nullable().optional(),
    consultationMode: consultationMode.nullable().optional(),
  })
  .strict()
  .refine(notEmpty, 'At least one field is required');

/** PUT /received/:id/reply: the reviewed doctor answers publicly. */
export const replySchema = z
  .object({ text: z.string().trim().min(1, 'Reply cannot be empty').max(REPLY_MAX_LENGTH) })
  .strict();

/** PATCH /admin/:id/moderation */
export const moderationSchema = z
  .object({
    status: z.enum(REVIEW_STATUSES),
    reason: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .refine((value) => value.status === 'published' || Boolean(value.reason), {
    path: ['reason'],
    message: 'A reason is required when hiding or removing a review',
  });

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

export const reviewIdParamSchema = z.object({ id: objectId });
export const doctorIdParamSchema = z.object({ doctorId: objectId });

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** GET /doctors/:doctorId: published reviews of one doctor. */
export const doctorReviewsQuerySchema = z
  .object({
    page,
    limit,
    rating: z.coerce.number().int().min(MIN_RATING).max(MAX_RATING).optional(),
    withComment: queryBoolean.optional(),
    sortBy: z.enum(['createdAt', 'rating']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

/** GET /mine: reviews the signed-in patient wrote. */
export const myReviewsQuerySchema = z.object({ page, limit }).strict();

/** GET /received: reviews about the signed-in doctor. */
export const receivedReviewsQuerySchema = z
  .object({
    page,
    limit,
    status: z.enum(REVIEW_STATUSES).optional(),
    hasReply: queryBoolean.optional(),
  })
  .strict();

/** GET /admin: every review. */
export const adminReviewsQuerySchema = z
  .object({
    page,
    limit,
    doctorId: objectId.optional(),
    reviewerUserId: objectId.optional(),
    patientId: objectId.optional(),
    status: z.enum(REVIEW_STATUSES).optional(),
    rating: z.coerce.number().int().min(MIN_RATING).max(MAX_RATING).optional(),
    minRating: z.coerce.number().int().min(MIN_RATING).max(MAX_RATING).optional(),
    maxRating: z.coerce.number().int().min(MIN_RATING).max(MAX_RATING).optional(),
    hasReply: queryBoolean.optional(),
    search: z.string().trim().max(200).optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'rating']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine((q) => q.minRating === undefined || q.maxRating === undefined || q.minRating <= q.maxRating, {
    path: ['minRating'],
    message: 'minRating cannot be greater than maxRating',
  });

export type CreateReviewInput = z.infer<typeof createReviewSchema>;
export type UpdateReviewInput = z.infer<typeof updateReviewSchema>;
export type ModerationInput = z.infer<typeof moderationSchema>;
export type DoctorReviewsQuery = z.infer<typeof doctorReviewsQuerySchema>;
export type MyReviewsQuery = z.infer<typeof myReviewsQuerySchema>;
export type ReceivedReviewsQuery = z.infer<typeof receivedReviewsQuerySchema>;
export type AdminReviewsQuery = z.infer<typeof adminReviewsQuerySchema>;
