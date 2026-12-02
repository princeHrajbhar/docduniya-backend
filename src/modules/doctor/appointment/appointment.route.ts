import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { AppointmentController } from './appointment.controller.js';
import type { Perspective, TransitionName } from './appointment.types.js';
import {
  adminBookingSchema,
  bookingSchema,
  cancelSchema,
  completeSchema,
  confirmSchema,
  notesSchema,
  rescheduleSchema,
} from './appointment.validation.js';

/**
 * Appointment access policy
 *  - every signed-in user: search doctors and their next free time (/search)
 *  - patient:   book (hold -> confirm, or both at once), see, cancel and reschedule their OWN
 *               appointments (/, /holds, /mine)
 *  - doctor:    the appointments booked with them: check in, start, complete, no-show, cancel,
 *               notes (/doctor)
 *  - organization creator (doctor role): appointments at the organizations they created:
 *               check in, no-show, cancel, reschedule, notes (/organization)
 *  - admin, super-admin: every appointment, every action (/admin), and booking on behalf of a
 *               patient (POST /admin/book)
 *
 * Free time slots come from GET /api/doctor/availability/doctors/:doctorId/slots.
 */

const router = Router();
const controller = new AppointmentController();

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to this appointment action', 403, ErrorCode.FORBIDDEN),
    );
  };

const { PATIENT, DOCTOR, ADMIN, SUPER_ADMIN } = USER_ROLES;

/** Read + manage routes for one side of the appointment. */
function sideRouter(perspective: Perspective, options: { transitions: TransitionName[]; reschedule: boolean }): Router {
  const r = Router();
  r.get('/', controller.list(perspective));
  r.get('/:id', controller.get(perspective));
  r.post('/:id/cancel', validate(cancelSchema), controller.cancel(perspective));
  if (options.reschedule) r.post('/:id/reschedule', validate(rescheduleSchema), controller.reschedule(perspective));
  for (const name of options.transitions) {
    r.post(`/:id/${name}`, ...(name === 'complete' ? [validate(completeSchema)] : []), controller.transition(perspective, name));
  }
  if (perspective !== 'patient') r.patch('/:id/notes', validate(notesSchema), controller.notes(perspective));
  return r;
}

router.use(protect);

// ---------------------------------------------------------------------------
// Everyone signed in: find a doctor
// ---------------------------------------------------------------------------
router.get('/search', allowRoles(PATIENT, DOCTOR, ADMIN, SUPER_ADMIN), controller.searchDoctors.bind(controller));

// ---------------------------------------------------------------------------
// Patient: booking (like placing an order)
// ---------------------------------------------------------------------------
router.post('/', allowRoles(PATIENT), validate(bookingSchema), controller.book.bind(controller));
router.post('/holds', allowRoles(PATIENT), validate(bookingSchema), controller.hold.bind(controller));
router.post('/holds/:id/confirm', allowRoles(PATIENT), validate(confirmSchema), controller.confirm.bind(controller));
router.delete('/holds/:id', allowRoles(PATIENT), controller.releaseHold.bind(controller));

const mine = sideRouter('patient', { transitions: [], reschedule: true });
router.use('/mine', allowRoles(PATIENT), mine);

// ---------------------------------------------------------------------------
// Doctor: appointments booked with them
// ---------------------------------------------------------------------------
const doctor = sideRouter('doctor', { transitions: ['check-in', 'start', 'complete', 'no-show'], reschedule: false });
router.use('/doctor', allowRoles(DOCTOR), doctor);

// ---------------------------------------------------------------------------
// Organization creator: front desk for their organizations
// ---------------------------------------------------------------------------
const organization = sideRouter('organization', { transitions: ['check-in', 'no-show'], reschedule: true });
router.use('/organization', allowRoles(DOCTOR), organization);

// ---------------------------------------------------------------------------
// Admin & super-admin: everything
// ---------------------------------------------------------------------------
router.post('/admin/book', allowRoles(ADMIN, SUPER_ADMIN), validate(adminBookingSchema), controller.bookForPatient.bind(controller));
const admin = sideRouter('admin', { transitions: ['check-in', 'start', 'complete', 'no-show'], reschedule: true });
router.use('/admin', allowRoles(ADMIN, SUPER_ADMIN), admin);

export default router;
