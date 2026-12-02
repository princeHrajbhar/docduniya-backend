import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { DoctorReviewService } from './doctorReview.service.js';
import { toAdminReview, toOwnReview, toPublicReview, toRatingSummary, toReceivedReview } from './doctorReview.dto.js';
import type { ReviewActor } from './doctorReview.types.js';
import {
  adminReviewsQuerySchema,
  doctorIdParamSchema,
  doctorReviewsQuerySchema,
  myReviewsQuerySchema,
  receivedReviewsQuerySchema,
  reviewIdParamSchema,
  type CreateReviewInput,
  type ModerationInput,
  type UpdateReviewInput,
} from './doctorReview.validation.js';

const service = new DoctorReviewService();

function actorOf(req: AuthRequest): ReviewActor {
  return { userId: req.user!.userId, role: req.user!.role };
}

function pagination(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

export class DoctorReviewController {
  // =========================================================================
  // Patient: own reviews
  // =========================================================================

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const review = await service.create(actorOf(req), req.body as CreateReviewInput);
      res.status(201).json({ success: true, message: 'Review submitted', data: toOwnReview(review) });
    } catch (error) { next(error); }
  }

  async listMine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = myReviewsQuerySchema.parse(req.query);
      const { reviews, total } = await service.listMine(actorOf(req), query);
      res.status(200).json({ success: true, data: reviews.map(toOwnReview), pagination: pagination(query.page, query.limit, total) });
    } catch (error) { next(error); }
  }

  async getMine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      res.status(200).json({ success: true, data: toOwnReview(await service.getMine(actorOf(req), id)) });
    } catch (error) { next(error); }
  }

  async updateMine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      const review = await service.updateMine(actorOf(req), id, req.body as UpdateReviewInput);
      res.status(200).json({ success: true, message: 'Review updated', data: toOwnReview(review) });
    } catch (error) { next(error); }
  }

  async deleteMine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      await service.deleteMine(actorOf(req), id);
      res.status(200).json({ success: true, message: 'Review deleted', data: { id } });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Any signed-in user
  // =========================================================================

  async listForDoctor(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctorId } = doctorIdParamSchema.parse(req.params);
      const query = doctorReviewsQuerySchema.parse(req.query);
      const { reviews, total, summary } = await service.listForDoctor(doctorId, query);
      res.status(200).json({
        success: true,
        summary: toRatingSummary(summary),
        data: reviews.map(toPublicReview),
        pagination: pagination(query.page, query.limit, total),
      });
    } catch (error) { next(error); }
  }

  async ratingSummary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctorId } = doctorIdParamSchema.parse(req.params);
      res.status(200).json({ success: true, data: toRatingSummary(await service.summaryForDoctor(doctorId)) });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Doctor: reviews about their own profile
  // =========================================================================

  async listReceived(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = receivedReviewsQuerySchema.parse(req.query);
      const { reviews, total, summary } = await service.listReceived(actorOf(req), query);
      res.status(200).json({
        success: true,
        summary: toRatingSummary(summary),
        data: reviews.map(toReceivedReview),
        pagination: pagination(query.page, query.limit, total),
      });
    } catch (error) { next(error); }
  }

  async reply(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      const review = await service.reply(actorOf(req), id, (req.body as { text: string }).text);
      res.status(200).json({ success: true, message: 'Reply saved', data: toReceivedReview(review) });
    } catch (error) { next(error); }
  }

  async deleteReply(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      const review = await service.deleteReply(actorOf(req), id);
      res.status(200).json({ success: true, message: 'Reply removed', data: toReceivedReview(review) });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Admin / super-admin
  // =========================================================================

  async adminList(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = adminReviewsQuerySchema.parse(req.query);
      const { reviews, total } = await service.adminList(query);
      res.status(200).json({ success: true, data: reviews.map(toAdminReview), pagination: pagination(query.page, query.limit, total) });
    } catch (error) { next(error); }
  }

  async adminGet(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      res.status(200).json({ success: true, data: toAdminReview(await service.loadById(id)) });
    } catch (error) { next(error); }
  }

  async adminUpdate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      const review = await service.adminUpdate(id, req.body as UpdateReviewInput, actorOf(req));
      res.status(200).json({ success: true, message: 'Review updated', data: toAdminReview(review) });
    } catch (error) { next(error); }
  }

  async moderate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      const review = await service.moderate(id, req.body as ModerationInput, actorOf(req));
      res.status(200).json({ success: true, message: `Review ${review.status}`, data: toAdminReview(review) });
    } catch (error) { next(error); }
  }

  async adminDeleteReply(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      const review = await service.adminDeleteReply(id, actorOf(req));
      res.status(200).json({ success: true, message: 'Reply removed', data: toAdminReview(review) });
    } catch (error) { next(error); }
  }

  async recalculateRatings(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await service.recalculateAllRatings(actorOf(req));
      res.status(200).json({ success: true, message: 'Doctor ratings recalculated', data });
    } catch (error) { next(error); }
  }

  async adminDelete(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = reviewIdParamSchema.parse(req.params);
      await service.adminDelete(id, actorOf(req));
      res.status(200).json({ success: true, message: 'Review deleted', data: { id } });
    } catch (error) { next(error); }
  }
}
