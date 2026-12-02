import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { DoctorAvailabilityController } from './doctorAvailability.controller.js';
import { createScheduleSchema, timeOffSchema, updateScheduleSchema } from './doctorAvailability.validation.js';

/**
 * Doctor availability access policy
 *  - organization creator (doctor): create, read, edit and delete the schedules of doctors at
 *                                   the organizations THEY created (/schedules)
 *  - admin, super-admin:            the same on every organization (/schedules)
 *  - doctor:                        read-only view of their own schedules (/me/schedules)
 *  - patient:                       no access to schedules; can only see free time slots to
 *                                   book (/doctors/:doctorId/slots), never the schedule itself
 */

const router = Router();
const controller = new DoctorAvailabilityController();

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to doctor schedules', 403, ErrorCode.FORBIDDEN),
    );
  };

const { PATIENT, DOCTOR, ADMIN, SUPER_ADMIN } = USER_ROLES;

router.use(protect);

// ---------------------------------------------------------------------------
// Organization creator & admins: manage schedules
// (the service checks the doctor actually created the organization)
// ---------------------------------------------------------------------------
const schedules = Router();
schedules.use(allowRoles(DOCTOR, ADMIN, SUPER_ADMIN));
schedules.post('/', validate(createScheduleSchema), controller.create.bind(controller));
schedules.get('/', controller.list.bind(controller));
schedules.get('/:id', controller.get.bind(controller));
schedules.patch('/:id', validate(updateScheduleSchema), controller.update.bind(controller));
schedules.delete('/:id', controller.remove.bind(controller));
schedules.post('/:id/time-off', validate(timeOffSchema), controller.addTimeOff.bind(controller));
schedules.delete('/:id/time-off/:itemId', controller.removeTimeOff.bind(controller));
router.use('/schedules', schedules);

// ---------------------------------------------------------------------------
// Doctor: own schedules, read-only
// ---------------------------------------------------------------------------
router.get('/me/schedules', allowRoles(DOCTOR), controller.listMine.bind(controller));

// ---------------------------------------------------------------------------
// Anyone signed in: free slots for booking
// ---------------------------------------------------------------------------
router.get('/doctors/:doctorId/slots', allowRoles(PATIENT, DOCTOR, ADMIN, SUPER_ADMIN), controller.slots.bind(controller));

export default router;
