import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { DoctorReviewController } from './doctorReview.controller.js';
import { createReviewSchema, moderationSchema, replySchema, updateReviewSchema } from './doctorReview.validation.js';

/**
 * Doctor review access policy
 *  - patient:              write, read, edit and delete their OWN reviews (/, /mine)
 *  - doctor:               see reviews about their own profile and reply to them (/received);
 *                          doctors never write reviews and can never delete a patient's review or rating
 *  - every signed-in role: read a doctor's published reviews and rating summary (/doctors/:doctorId)
 *  - admin, super-admin:   read, edit, moderate and delete every review (/admin)
 */

const router = Router();
const controller = new DoctorReviewController();

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to this review action', 403, ErrorCode.FORBIDDEN),
    );
  };

const { PATIENT, DOCTOR, ADMIN, SUPER_ADMIN } = USER_ROLES;

router.use(protect);

// ---------------------------------------------------------------------------
// Any signed-in user: a doctor's published reviews
// ---------------------------------------------------------------------------
const doctors = Router();
doctors.use(allowRoles(PATIENT, DOCTOR, ADMIN, SUPER_ADMIN));
doctors.get('/:doctorId', controller.listForDoctor.bind(controller));
doctors.get('/:doctorId/summary', controller.ratingSummary.bind(controller));
router.use('/doctors', doctors);

// ---------------------------------------------------------------------------
// Doctor: reviews about their own profile
// ---------------------------------------------------------------------------
const received = Router();
received.use(allowRoles(DOCTOR));
received.get('/', controller.listReceived.bind(controller));
received.put('/:id/reply', validate(replySchema), controller.reply.bind(controller));
received.delete('/:id/reply', controller.deleteReply.bind(controller));
router.use('/received', received);

// ---------------------------------------------------------------------------
// Admin & super-admin: every review
// ---------------------------------------------------------------------------
const admin = Router();
admin.use(allowRoles(ADMIN, SUPER_ADMIN));
admin.get('/', controller.adminList.bind(controller));
admin.post('/recalculate-ratings', controller.recalculateRatings.bind(controller));
admin.get('/:id', controller.adminGet.bind(controller));
admin.patch('/:id', validate(updateReviewSchema), controller.adminUpdate.bind(controller));
admin.patch('/:id/moderation', validate(moderationSchema), controller.moderate.bind(controller));
admin.delete('/:id/reply', controller.adminDeleteReply.bind(controller));
admin.delete('/:id', controller.adminDelete.bind(controller));
router.use('/admin', admin);

// ---------------------------------------------------------------------------
// Patient: own reviews
// ---------------------------------------------------------------------------
const mine = Router();
mine.use(allowRoles(PATIENT));
mine.get('/', controller.listMine.bind(controller));
mine.get('/:id', controller.getMine.bind(controller));
mine.patch('/:id', validate(updateReviewSchema), controller.updateMine.bind(controller));
mine.delete('/:id', controller.deleteMine.bind(controller));
router.use('/mine', mine);

router.post('/', allowRoles(PATIENT), validate(createReviewSchema), controller.create.bind(controller));

export default router;
