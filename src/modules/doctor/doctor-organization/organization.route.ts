import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { uploadLimiter } from '../../../middlewares/rateLimiter.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { createUploadFields } from '../../file-manager/index.js';
import { OrganizationController } from './organization.controller.js';
import { MAX_DOCUMENT_BYTES, UPLOAD_FIELD, UPLOAD_POLICIES } from './organization.types.js';
import {
  adminCreateOrganizationSchema,
  createOrganizationSchema,
  statusChangeSchema,
  updateOrganizationSchema,
  verificationDecisionSchema,
} from './organization.validation.js';

/**
 * Organization access policy
 *  - doctor:             create organizations and fully manage the ones THEY created (/mine);
 *                        browse and view other organizations that admins have verified (/, /:id)
 *  - admin, super-admin: list, read, create, update, delete, verify and change the status of
 *                        every organization (/admin)
 *  - patient & every other role: no access
 *
 * A new organization always starts unverified and unlisted; only an admin can verify it.
 */

const router = Router();
const controller = new OrganizationController();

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
        : new AppError('You do not have access to organizations', 403, ErrorCode.FORBIDDEN),
    );
  };

const { DOCTOR, ADMIN, SUPER_ADMIN } = USER_ROLES;

/** File routes shared by /mine/:id and /admin/:id (the controller resolves which organization). */
function mountFileRoutes(r: Router): void {
  r.put('/:id/files/:slot', uploadLimiter, upload, controller.setAsset.bind(controller));
  r.delete('/:id/files/:slot', controller.removeAsset.bind(controller));
  r.put('/:id/accreditations/:itemId/certificate', uploadLimiter, upload, controller.setAccreditationCertificate.bind(controller));
  r.delete('/:id/accreditations/:itemId/certificate', controller.removeAccreditationCertificate.bind(controller));
  r.post('/:id/photos', uploadLimiter, upload, controller.addPhoto.bind(controller));
  r.delete('/:id/photos/:photoIndex', controller.removePhoto.bind(controller));
}

router.use(protect);

// ---------------------------------------------------------------------------
// Doctor: organizations they created
// ---------------------------------------------------------------------------
const mine = Router();
mine.use(allowRoles(DOCTOR));
mine.post('/', validate(createOrganizationSchema), controller.createOwn.bind(controller));
mine.get('/', controller.listMine.bind(controller));
mine.get('/:id', controller.get.bind(controller));
mine.patch('/:id', validate(updateOrganizationSchema), controller.update.bind(controller));
mine.delete('/:id', controller.remove.bind(controller));
mine.post('/:id/verification/submit', controller.submitForVerification.bind(controller));
mountFileRoutes(mine);
router.use('/mine', mine);

// ---------------------------------------------------------------------------
// Admin & super-admin: every organization
// ---------------------------------------------------------------------------
const admin = Router();
admin.use(allowRoles(ADMIN, SUPER_ADMIN));
admin.get('/', controller.adminList.bind(controller));
admin.post('/', validate(adminCreateOrganizationSchema), controller.createForOwner.bind(controller));
admin.get('/:id', controller.get.bind(controller));
admin.patch('/:id', validate(updateOrganizationSchema), controller.update.bind(controller));
admin.delete('/:id', controller.remove.bind(controller));
admin.patch('/:id/verification', validate(verificationDecisionSchema), controller.decideVerification.bind(controller));
admin.patch('/:id/status', validate(statusChangeSchema), controller.changeStatus.bind(controller));
mountFileRoutes(admin);
router.use('/admin', admin);

// ---------------------------------------------------------------------------
// Doctors (and admins): browse verified organizations to join
// ---------------------------------------------------------------------------
const browse = Router();
browse.use(allowRoles(DOCTOR, ADMIN, SUPER_ADMIN));
browse.get('/', controller.browse.bind(controller));
browse.get('/:id', controller.getVisible.bind(controller));
router.use('/', browse);

export default router;
