import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { OrganizationService } from './organization.service.js';
import {
  toOrganizationCard,
  toOrganizationPublic,
  toOrganizationResponse,
  toOrganizationSummary,
} from './organization.dto.js';
import { UPLOAD_FIELD, type Actor } from './organization.types.js';
import {
  accreditationParamSchema,
  adminOrganizationListSchema,
  assetSlotParamSchema,
  browseOrganizationsSchema,
  organizationIdParamSchema,
  photoParamSchema,
  type AdminCreateOrganizationInput,
  type CreateOrganizationInput,
  type StatusChange,
  type UpdateOrganizationInput,
  type VerificationDecision,
} from './organization.validation.js';
import type { IOrganization } from './organization.model.js';

const service = new OrganizationService();

function actorOf(req: AuthRequest): Actor {
  const role = req.user!.role;
  return { userId: req.user!.userId, isAdmin: role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN };
}

/** `/mine/:id` resolves only the caller's own organization; `/admin/:id` any organization. */
function targetOf(req: AuthRequest): Promise<IOrganization> {
  const { id } = organizationIdParamSchema.parse(req.params);
  return service.resolve(actorOf(req), id);
}

function uploadedFile(req: AuthRequest): Express.Multer.File {
  const files = Array.isArray(req.files) ? req.files : req.files?.[UPLOAD_FIELD];
  const file = Array.isArray(files) ? files[0] : undefined;
  if (!file) throw new AppError(`A file is required in the "${UPLOAD_FIELD}" field`, 400, ErrorCode.BAD_REQUEST);
  return file;
}

async function respond(res: Response, status: number, organization: IOrganization, message?: string) {
  res.status(status).json({ success: true, ...(message ? { message } : {}), data: await toOrganizationResponse(organization) });
}

function pagination(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

export class OrganizationController {
  // =========================================================================
  // CRUD (doctor: own organizations; admin: any)
  // =========================================================================

  async createOwn(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.createOwn(req.user!.userId, req.body as CreateOrganizationInput);
      await respond(res, 201, organization, 'Organization created. It will be visible to other doctors once an admin verifies it.');
    } catch (error) { next(error); }
  }

  async createForOwner(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.createForOwner(req.body as AdminCreateOrganizationInput, req.user!.userId);
      await respond(res, 201, organization, 'Organization created');
    } catch (error) { next(error); }
  }

  async listMine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organizations = await service.listOwned(req.user!.userId);
      res.status(200).json({ success: true, data: await Promise.all(organizations.map(toOrganizationSummary)) });
    } catch (error) { next(error); }
  }

  async get(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      await respond(res, 200, await targetOf(req));
    } catch (error) { next(error); }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.update(await targetOf(req), req.body as UpdateOrganizationInput, actorOf(req));
      await respond(res, 200, organization, 'Organization updated');
    } catch (error) { next(error); }
  }

  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await targetOf(req);
      await service.remove(organization, actorOf(req));
      res.status(200).json({ success: true, message: 'Organization deleted', data: { id: String(organization._id) } });
    } catch (error) { next(error); }
  }

  async adminList(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = adminOrganizationListSchema.parse(req.query);
      const { organizations, total } = await service.adminList(query);
      res.status(200).json({
        success: true,
        data: await Promise.all(organizations.map(toOrganizationSummary)),
        pagination: pagination(query.page, query.limit, total),
      });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Browsing other organizations (doctors)
  // =========================================================================

  async browse(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = browseOrganizationsSchema.parse(req.query);
      const near: [number, number] | undefined =
        query.lng !== undefined && query.lat !== undefined ? [query.lng, query.lat] : undefined;
      const { organizations, total } = await service.browse(query);
      res.status(200).json({
        success: true,
        data: await Promise.all(organizations.map((organization) => toOrganizationCard(organization, near))),
        pagination: pagination(query.page, query.limit, total),
      });
    } catch (error) { next(error); }
  }

  async getVisible(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = organizationIdParamSchema.parse(req.params);
      const organization = await service.getVisible(req.user!.userId, id);
      res.status(200).json({ success: true, data: await toOrganizationPublic(organization, req.user!.userId) });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Verification & status
  // =========================================================================

  async submitForVerification(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.submitForVerification(await targetOf(req), actorOf(req));
      await respond(res, 200, organization, 'Organization submitted for verification');
    } catch (error) { next(error); }
  }

  async decideVerification(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.decideVerification(await targetOf(req), req.body as VerificationDecision, actorOf(req));
      await respond(res, 200, organization, `Verification set to ${organization.verificationStatus}`);
    } catch (error) { next(error); }
  }

  async changeStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.changeStatus(await targetOf(req), req.body as StatusChange, actorOf(req));
      await respond(res, 200, organization, `Organization status set to ${organization.status}`);
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Files
  // =========================================================================

  async setAsset(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slot } = assetSlotParamSchema.parse(req.params);
      const organization = await service.setAsset(await targetOf(req), slot, uploadedFile(req), actorOf(req));
      await respond(res, 200, organization, 'File uploaded');
    } catch (error) { next(error); }
  }

  async removeAsset(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slot } = assetSlotParamSchema.parse(req.params);
      const organization = await service.removeAsset(await targetOf(req), slot, actorOf(req));
      await respond(res, 200, organization, 'File removed');
    } catch (error) { next(error); }
  }

  async setAccreditationCertificate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { itemId } = accreditationParamSchema.parse(req.params);
      const organization = await service.setAccreditationCertificate(await targetOf(req), itemId, uploadedFile(req), actorOf(req));
      await respond(res, 200, organization, 'Certificate uploaded');
    } catch (error) { next(error); }
  }

  async removeAccreditationCertificate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { itemId } = accreditationParamSchema.parse(req.params);
      const organization = await service.removeAccreditationCertificate(await targetOf(req), itemId, actorOf(req));
      await respond(res, 200, organization, 'Certificate removed');
    } catch (error) { next(error); }
  }

  async addPhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const organization = await service.addPhoto(await targetOf(req), uploadedFile(req), actorOf(req));
      await respond(res, 200, organization, 'Photo added');
    } catch (error) { next(error); }
  }

  async removePhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { photoIndex } = photoParamSchema.parse(req.params);
      const organization = await service.removePhoto(await targetOf(req), photoIndex ?? -1, actorOf(req));
      await respond(res, 200, organization, 'Photo removed');
    } catch (error) { next(error); }
  }
}
