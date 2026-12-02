import { Router, type NextFunction, type Response } from 'express';
import { protect, type AuthRequest } from '../../../middlewares/auth.middleware.js';
import { validate } from '../../../middlewares/validate.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { OrganizationMembershipController } from './organizationMembership.controller.js';
import {
  doctorAcceptSchema,
  endSchema,
  invitationSchema,
  joinRequestSchema,
  membershipUpdateSchema,
  organizationAcceptSchema,
  respondSchema,
} from './organizationMembership.validation.js';

/**
 * Organization membership (joining) access policy
 *  - doctor:               ask to join an organization; accept / reject invitations; withdraw
 *                          own requests; leave (/doctor)
 *  - organization creator: find doctors and invite them; accept / reject join requests;
 *                          withdraw invitations; remove members; edit a member's role
 *                          (/organization), only for organizations THEY created
 *  - admin, super-admin:   see every membership; remove members; edit roles (/admin)
 *  - patient:              no access
 * Doctors find organizations to join with GET /api/doctor/organizations.
 */

const router = Router();
const controller = new OrganizationMembershipController();

/** Exact role match; unlike `authorize`, nobody is let through implicitly. */
const allowRoles = (...roles: string[]) =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    next(
      req.user && roles.includes(req.user.role)
        ? undefined
        : new AppError('You do not have access to organization memberships', 403, ErrorCode.FORBIDDEN),
    );
  };

const { DOCTOR, ADMIN, SUPER_ADMIN } = USER_ROLES;

router.use(protect);

// ---------------------------------------------------------------------------
// Doctor side
// ---------------------------------------------------------------------------
const doctor = Router();
doctor.use(allowRoles(DOCTOR));
doctor.post('/requests', validate(joinRequestSchema), controller.requestToJoin);
doctor.get('/', controller.list('doctor'));
doctor.get('/:id', controller.get('doctor'));
doctor.post('/:id/accept', validate(doctorAcceptSchema), controller.acceptInvitation);
doctor.post('/:id/reject', validate(respondSchema), controller.reject('doctor'));
doctor.post('/:id/withdraw', validate(respondSchema), controller.withdraw('doctor'));
doctor.post('/:id/leave', validate(endSchema), controller.leave);
router.use('/doctor', doctor);

// ---------------------------------------------------------------------------
// Organization creator side
// ---------------------------------------------------------------------------
const organization = Router();
organization.use(allowRoles(DOCTOR));
organization.get('/doctors', controller.lookupDoctors);
organization.post('/invitations', validate(invitationSchema), controller.invite);
organization.get('/', controller.list('organization'));
organization.get('/:id', controller.get('organization'));
organization.post('/:id/accept', validate(organizationAcceptSchema), controller.acceptRequest);
organization.post('/:id/reject', validate(respondSchema), controller.reject('organization'));
organization.post('/:id/withdraw', validate(respondSchema), controller.withdraw('organization'));
organization.post('/:id/remove', validate(endSchema), controller.remove('organization'));
organization.patch('/:id', validate(membershipUpdateSchema), controller.update('organization'));
router.use('/organization', organization);

// ---------------------------------------------------------------------------
// Admin & super-admin
// ---------------------------------------------------------------------------
const admin = Router();
admin.use(allowRoles(ADMIN, SUPER_ADMIN));
admin.get('/', controller.list('admin'));
admin.get('/:id', controller.get('admin'));
admin.post('/:id/remove', validate(endSchema), controller.remove('admin'));
admin.patch('/:id', validate(membershipUpdateSchema), controller.update('admin'));
router.use('/admin', admin);

export default router;
