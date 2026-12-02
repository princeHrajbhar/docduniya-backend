import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { uploadLimiter } from '../../../middlewares/rateLimiter.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { createUploadFields } from '../../file-manager/index.js';
import { DoctorProfileController } from './doctorProfile.controller.js';
import { MAX_DOCUMENT_BYTES, UPLOAD_FIELD, UPLOAD_POLICIES } from './doctorProfile.types.js';
import {
  adminCreateDoctorProfileSchema,
  adminUpdateDoctorProfileSchema,
  createDoctorProfileSchema,
  statusChangeSchema,
  updateDoctorProfileSchema,
  verificationDecisionSchema,
} from './doctorProfile.validation.js';

/**
 * Doctor profile access policy
 *  - doctor:             create / read / update their OWN profile and its files (/me)
 *  - admin, super-admin: full CRUD, verification and status on every profile (/admin)
 *  - patient & every other role: no access
 */

const router = Router();
const controller = new DoctorProfileController();

/** Accepts images and PDFs; each endpoint then enforces its own stricter rule (e.g. image only). */
const upload = createUploadFields({
  maxFileSizeBytes: MAX_DOCUMENT_BYTES,
  maxFiles: 1,
  fields: [
    {
      name: UPLOAD_FIELD,
      maxCount: 1,
      mimeTypes: UPLOAD_POLICIES.document.mimeTypes,
      extensions: UPLOAD_POLICIES.document.extensions,
    },
  ],
});

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to doctor profiles', 403, ErrorCode.FORBIDDEN),
    );
  };

/** File routes shared by /me and /admin/:id (the controller resolves which profile). */
function mountFileRoutes(r: Router, prefix: string): void {
  r.put(`${prefix}/files/:slot`, uploadLimiter, upload, controller.setProfileAsset.bind(controller));
  r.delete(`${prefix}/files/:slot`, controller.removeProfileAsset.bind(controller));
  r.put(`${prefix}/:section/:itemId/document`, uploadLimiter, upload, controller.setItemDocument.bind(controller));
  r.delete(`${prefix}/:section/:itemId/document`, controller.removeItemDocument.bind(controller));
  r.post(`${prefix}/practice-locations/:itemId/photos`, uploadLimiter, upload, controller.addLocationPhoto.bind(controller));
  r.delete(`${prefix}/practice-locations/:itemId/photos/:photoIndex`, controller.removeLocationPhoto.bind(controller));
}

router.use(protect);

// ---------------------------------------------------------------------------
// Doctor: own profile
// ---------------------------------------------------------------------------
const me = Router();
me.use(allowRoles(USER_ROLES.DOCTOR));
me.post('/', validate(createDoctorProfileSchema), controller.createOwn.bind(controller));
me.get('/', controller.get.bind(controller));
me.patch('/', validate(updateDoctorProfileSchema), controller.update.bind(controller));
me.post('/verification/submit', controller.submitForVerification.bind(controller));
mountFileRoutes(me, '');
router.use('/me', me);

// ---------------------------------------------------------------------------
// Admin & super-admin: every profile
// ---------------------------------------------------------------------------
const admin = Router();
admin.use(allowRoles(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN));
admin.get('/', controller.list.bind(controller));
admin.post('/', validate(adminCreateDoctorProfileSchema), controller.createForUser.bind(controller));
admin.get('/:id', controller.get.bind(controller));
admin.patch('/:id', validate(adminUpdateDoctorProfileSchema), controller.update.bind(controller));
admin.delete('/:id', controller.remove.bind(controller));
admin.patch('/:id/verification', validate(verificationDecisionSchema), controller.decideVerification.bind(controller));
admin.patch('/:id/status', validate(statusChangeSchema), controller.changeStatus.bind(controller));
admin.patch('/:id/payout-verification', controller.verifyPayout.bind(controller));
admin.patch('/:id/:section/:itemId/verification', controller.verifyItem.bind(controller));
mountFileRoutes(admin, '/:id');
router.use('/admin', admin);

export default router;
