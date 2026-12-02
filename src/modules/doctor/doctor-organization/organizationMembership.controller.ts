import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { OrganizationMembershipService, type MembershipPerspective } from './organizationMembership.service.js';
import { toDoctorLookupResult, toMembershipResponse, toMembershipSummary } from './organizationMembership.dto.js';
import type { Actor } from './organization.types.js';
import type { IOrganizationMembership } from './organizationMembership.model.js';
import {
  doctorLookupSchema,
  membershipIdParamSchema,
  membershipListSchema,
  type DoctorAcceptInput,
  type EndInput,
  type InvitationInput,
  type JoinRequestInput,
  type MembershipUpdateInput,
  type OrganizationAcceptInput,
  type RespondInput,
} from './organizationMembership.validation.js';

const service = new OrganizationMembershipService();

function actorOf(req: AuthRequest): Actor {
  const role = req.user!.role;
  return { userId: req.user!.userId, isAdmin: role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN };
}

function respond(
  res: Response,
  status: number,
  membership: IOrganizationMembership,
  perspective: MembershipPerspective,
  message: string,
  extra: Record<string, unknown> = {},
) {
  res.status(status).json({ success: true, message, data: toMembershipResponse(membership, perspective), ...extra });
}

type Handler = (req: AuthRequest, res: Response, next: NextFunction) => Promise<void>;

/** Runs an action on the membership named in the URL, resolved for the given side. */
function onMembership(
  perspective: MembershipPerspective,
  action: (membership: IOrganizationMembership, req: AuthRequest, res: Response) => Promise<void>,
): Handler {
  return async (req, res, next) => {
    try {
      const membership = await service.resolve(perspective, actorOf(req), membershipIdParamSchema.parse(req.params).id);
      await action(membership, req, res);
    } catch (error) { next(error); }
  };
}

export class OrganizationMembershipController {
  // ---- start ------------------------------------------------------------------

  requestToJoin: Handler = async (req, res, next) => {
    try {
      const membership = await service.requestToJoin(req.user!.userId, req.body as JoinRequestInput);
      respond(res, 201, membership, 'doctor', 'Join request sent');
    } catch (error) { next(error); }
  };

  invite: Handler = async (req, res, next) => {
    try {
      const membership = await service.invite(actorOf(req), req.body as InvitationInput);
      respond(res, 201, membership, 'organization', 'Invitation sent');
    } catch (error) { next(error); }
  };

  // ---- read -------------------------------------------------------------------

  list(perspective: MembershipPerspective): Handler {
    return async (req, res, next) => {
      try {
        const query = membershipListSchema.parse(req.query);
        const { memberships, total } = await service.list(perspective, actorOf(req), query);
        res.status(200).json({
          success: true,
          data: memberships.map((m) => toMembershipSummary(m, perspective)),
          pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
        });
      } catch (error) { next(error); }
    };
  }

  get(perspective: MembershipPerspective): Handler {
    return onMembership(perspective, async (membership, _req, res) => {
      await membership.populate([
        { path: 'organizationId', select: 'name organizationCode type address.city status' },
        { path: 'doctorId', select: 'firstName lastName doctorCode primarySpecialization verificationStatus' },
      ]);
      res.status(200).json({ success: true, data: toMembershipResponse(membership, perspective) });
    });
  }

  lookupDoctors: Handler = async (req, res, next) => {
    try {
      const query = doctorLookupSchema.parse(req.query);
      const { doctors, total, links } = await service.lookupDoctors(actorOf(req), query);
      res.status(200).json({
        success: true,
        data: doctors.map((d) => toDoctorLookupResult(d, links.get(String(d._id)))),
        pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
      });
    } catch (error) { next(error); }
  };

  // ---- answer -----------------------------------------------------------------

  acceptInvitation = onMembership('doctor', async (membership, req, res) => {
    respond(res, 200, await service.acceptInvitation(membership, actorOf(req), req.body as DoctorAcceptInput), 'doctor', 'Invitation accepted. You are now a member.');
  });

  acceptRequest = onMembership('organization', async (membership, req, res) => {
    respond(res, 200, await service.acceptRequest(membership, actorOf(req), req.body as OrganizationAcceptInput), 'organization', 'Request accepted. The doctor is now a member.');
  });

  reject(perspective: MembershipPerspective): Handler {
    return onMembership(perspective, async (membership, req, res) => {
      respond(res, 200, await service.reject(membership, perspective, actorOf(req), req.body as RespondInput), perspective, 'Declined');
    });
  }

  withdraw(perspective: MembershipPerspective): Handler {
    return onMembership(perspective, async (membership, req, res) => {
      respond(res, 200, await service.withdraw(membership, perspective, actorOf(req), req.body as RespondInput), perspective, 'Withdrawn');
    });
  }

  // ---- end / edit ---------------------------------------------------------------

  leave = onMembership('doctor', async (membership, req, res) => {
    const { membership: ended, affectedAppointments } = await service.leave(membership, actorOf(req), req.body as EndInput);
    respond(res, 200, ended, 'doctor', 'You left the organization', { affectedAppointments });
  });

  remove(perspective: MembershipPerspective): Handler {
    return onMembership(perspective, async (membership, req, res) => {
      const { membership: ended, affectedAppointments } = await service.remove(membership, perspective, actorOf(req), req.body as EndInput);
      respond(res, 200, ended, perspective, 'Doctor removed from the organization', { affectedAppointments });
    });
  }

  update(perspective: MembershipPerspective): Handler {
    return onMembership(perspective, async (membership, req, res) => {
      respond(res, 200, await service.update(membership, actorOf(req), req.body as MembershipUpdateInput), perspective, 'Membership updated');
    });
  }
}
