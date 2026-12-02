import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { uploadLimiter } from '../../../middlewares/rateLimiter.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { createUploadFields } from '../../file-manager/index.js';
import { PatientDiagnosisController } from './patientDiagnosis.controller.js';
import { MAX_DOCUMENT_BYTES, UPLOAD_FIELD, UPLOAD_POLICIES, type Perspective } from './patientDiagnosis.types.js';
import {
  adminCreateSchema,
  adminUpdateSchema,
  doctorCreateSchema,
  doctorUpdateSchema,
  patientCreateSchema,
} from './patientDiagnosis.validation.js';

/**
 * Patient diagnosis (medical history) access policy
 *  - patient:            read their own history; add their own records (with reports); delete
 *                        records from their history (/me)
 *  - doctor:             create and update visit records, and read the history, ONLY for
 *                        patients who booked an appointment with them (/doctor); a doctor edits
 *                        only records they wrote and never deletes
 *  - admin, super-admin: full CRUD on every record, incl. restore and permanent delete (/admin)
 */

const router = Router();
const controller = new PatientDiagnosisController();

const upload = createUploadFields({
  maxFileSizeBytes: MAX_DOCUMENT_BYTES,
  maxFiles: 1,
  fields: [{ name: UPLOAD_FIELD, maxCount: 1, mimeTypes: UPLOAD_POLICIES.document.mimeTypes, extensions: UPLOAD_POLICIES.document.extensions }],
});

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to diagnosis records', 403, ErrorCode.FORBIDDEN),
    );
  };

function mountFileRoutes(r: Router, perspective: Perspective): void {
  r.post('/:id/documents', uploadLimiter, upload, controller.addDocument(perspective));
  r.delete('/:id/documents/:documentId', controller.removeDocument(perspective));
  r.put('/:id/lab-tests/:itemId/report', uploadLimiter, upload, controller.setLabReport(perspective));
}

router.use(protect);

// ---------------------------------------------------------------------------
// Patient: own history
// ---------------------------------------------------------------------------
const me = Router();
me.use(allowRoles(USER_ROLES.PATIENT));
me.get('/history', controller.history('patient'));
me.get('/', controller.list('patient'));
me.post('/', validate(patientCreateSchema), controller.createByPatient);
me.get('/:id', controller.get('patient'));
me.delete('/:id', controller.deleteByPatient);
mountFileRoutes(me, 'patient');
router.use('/me', me);

// ---------------------------------------------------------------------------
// Doctor: patients who booked with them
// ---------------------------------------------------------------------------
const doctor = Router();
doctor.use(allowRoles(USER_ROLES.DOCTOR));
doctor.get('/patients/:patientId/history', controller.history('doctor'));
doctor.get('/patients/:patientId', controller.list('doctor'));
doctor.post('/', validate(doctorCreateSchema), controller.createByDoctor);
doctor.get('/:id', controller.get('doctor'));
doctor.patch('/:id', validate(doctorUpdateSchema), controller.updateByDoctor);
mountFileRoutes(doctor, 'doctor');
router.use('/doctor', doctor);

// ---------------------------------------------------------------------------
// Admin & super-admin: everything
// ---------------------------------------------------------------------------
const admin = Router();
admin.use(allowRoles(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN));
admin.get('/patients/:patientId/history', controller.history('admin'));
admin.get('/', controller.list('admin'));
admin.post('/', validate(adminCreateSchema), controller.createByAdmin);
admin.get('/:id', controller.get('admin'));
admin.patch('/:id', validate(adminUpdateSchema), controller.updateByAdmin);
admin.delete('/:id', controller.deleteByAdmin);
admin.post('/:id/restore', controller.restore);
mountFileRoutes(admin, 'admin');
router.use('/admin', admin);

export default router;
