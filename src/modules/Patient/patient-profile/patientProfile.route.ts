import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { uploadLimiter } from '../../../middlewares/rateLimiter.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { createSingleImageUpload } from '../../file-manager/index.js';
import { PatientProfileController, PHOTO_FIELD } from './patientProfile.controller.js';
import {
  adminCreatePatientProfileSchema,
  adminUpdatePatientProfileSchema,
  createPatientProfileSchema,
  updatePatientProfileSchema,
} from './patientProfile.validation.js';

/**
 * Patient profile access policy
 *  - patient:              create / view / edit / photo for their OWN profile only (/me)
 *  - admin, super-admin:   full CRUD on every profile (/admin)
 *  - doctor & every other role: no access
 */

const router = Router();
const controller = new PatientProfileController();
const photoUpload = createSingleImageUpload(PHOTO_FIELD, 5 * 1024 * 1024);

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to patient profiles', 403, ErrorCode.FORBIDDEN),
    );
  };

router.use(protect);

// ---------------------------------------------------------------------------
// Patient: own profile
// ---------------------------------------------------------------------------
const me = Router();
me.use(allowRoles(USER_ROLES.PATIENT));
me.post('/', validate(createPatientProfileSchema), controller.createOwn.bind(controller));
me.get('/', controller.getOwn.bind(controller));
me.patch('/', validate(updatePatientProfileSchema), controller.updateOwn.bind(controller));
me.put('/photo', uploadLimiter, photoUpload, controller.setOwnPhoto.bind(controller));
me.delete('/photo', controller.removeOwnPhoto.bind(controller));
router.use('/me', me);

// ---------------------------------------------------------------------------
// Admin & super-admin: every profile
// ---------------------------------------------------------------------------
const admin = Router();
admin.use(allowRoles(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN));
admin.get('/', controller.list.bind(controller));
admin.post('/', validate(adminCreatePatientProfileSchema), controller.create.bind(controller));
admin.get('/:id', controller.getById.bind(controller));
admin.patch('/:id', validate(adminUpdatePatientProfileSchema), controller.update.bind(controller));
admin.delete('/:id', controller.remove.bind(controller));
admin.put('/:id/photo', uploadLimiter, photoUpload, controller.setPhoto.bind(controller));
admin.delete('/:id/photo', controller.removePhoto.bind(controller));
router.use('/admin', admin);

export default router;
