import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { USER_ROLES } from '../../auth/auth.model.js';
import { DoctorProfileService } from './doctorProfile.service.js';
import { toDoctorProfileResponse, toDoctorProfileSummary } from './doctorProfile.dto.js';
import { UPLOAD_FIELD, type Actor } from './doctorProfile.types.js';
import {
  assetSlotParamSchema,
  doctorProfileListSchema,
  itemDocumentParamSchema,
  itemVerificationParamSchema,
  itemVerificationSchema,
  locationPhotoParamSchema,
  profileIdParamSchema,
  type AdminCreateDoctorProfileInput,
  type CreateDoctorProfileInput,
  type DoctorProfileChanges,
  type StatusChange,
  type VerificationDecision,
} from './doctorProfile.validation.js';
import type { IDoctorProfile } from './doctorProfile.model.js';

const service = new DoctorProfileService();

function actorOf(req: AuthRequest): Actor {
  const role = req.user!.role;
  return { userId: req.user!.userId, isAdmin: role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN };
}

/** `/me/...` routes act on the caller's own profile; `/admin/:id/...` routes on the named one. */
function targetOf(req: AuthRequest): Promise<IDoctorProfile> {
  const id = typeof req.params.id === 'string' ? profileIdParamSchema.parse(req.params).id : undefined;
  return service.resolve(actorOf(req), id);
}

function uploadedFile(req: AuthRequest): Express.Multer.File {
  const files = Array.isArray(req.files) ? req.files : req.files?.[UPLOAD_FIELD];
  const file = Array.isArray(files) ? files[0] : undefined;
  if (!file) throw new AppError(`A file is required in the "${UPLOAD_FIELD}" field`, 400, ErrorCode.BAD_REQUEST);
  return file;
}

async function respond(res: Response, status: number, profile: IDoctorProfile, message?: string) {
  res.status(status).json({ success: true, ...(message ? { message } : {}), data: await toDoctorProfileResponse(profile) });
}

export class DoctorProfileController {
  // =========================================================================
  // Profile CRUD (doctor: own; admin: any)
  // =========================================================================

  async createOwn(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.createOwn(req.user!.userId, req.body as CreateDoctorProfileInput);
      await respond(res, 201, profile, 'Doctor profile created');
    } catch (error) { next(error); }
  }

  async createForUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.createForUser(req.body as AdminCreateDoctorProfileInput, req.user!.userId);
      await respond(res, 201, profile, 'Doctor profile created');
    } catch (error) { next(error); }
  }

  async get(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      await respond(res, 200, await targetOf(req));
    } catch (error) { next(error); }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.update(await targetOf(req), req.body as DoctorProfileChanges, actorOf(req));
      await respond(res, 200, profile, 'Doctor profile updated');
    } catch (error) { next(error); }
  }

  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await targetOf(req);
      await service.remove(profile, actorOf(req));
      res.status(200).json({ success: true, message: 'Doctor profile deleted', data: { id: String(profile._id) } });
    } catch (error) { next(error); }
  }

  async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = doctorProfileListSchema.parse(req.query);
      const { profiles, total } = await service.list(query);
      res.status(200).json({
        success: true,
        data: await Promise.all(profiles.map(toDoctorProfileSummary)),
        pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
      });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Verification & status
  // =========================================================================

  async submitForVerification(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.submitForVerification(await targetOf(req), actorOf(req));
      await respond(res, 200, profile, 'Profile submitted for verification');
    } catch (error) { next(error); }
  }

  async decideVerification(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.decideVerification(await targetOf(req), req.body as VerificationDecision, actorOf(req));
      await respond(res, 200, profile, `Verification set to ${profile.verificationStatus}`);
    } catch (error) { next(error); }
  }

  async verifyItem(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { section, itemId } = itemVerificationParamSchema.parse(req.params);
      const { status } = itemVerificationSchema.parse(req.body);
      const profile = await service.verifyItem(await targetOf(req), section, itemId, status, actorOf(req));
      await respond(res, 200, profile, `Entry verification set to ${status}`);
    } catch (error) { next(error); }
  }

  async verifyPayout(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { status } = itemVerificationSchema.parse(req.body);
      const profile = await service.verifyPayout(await targetOf(req), status, actorOf(req));
      await respond(res, 200, profile, `Payout verification set to ${status}`);
    } catch (error) { next(error); }
  }

  async changeStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.changeStatus(await targetOf(req), req.body as StatusChange, actorOf(req));
      await respond(res, 200, profile, `Doctor status set to ${profile.status}`);
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Files
  // =========================================================================

  async setProfileAsset(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slot } = assetSlotParamSchema.parse(req.params);
      const profile = await service.setProfileAsset(await targetOf(req), slot, uploadedFile(req), actorOf(req));
      await respond(res, 200, profile, 'File uploaded');
    } catch (error) { next(error); }
  }

  async removeProfileAsset(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slot } = assetSlotParamSchema.parse(req.params);
      const profile = await service.removeProfileAsset(await targetOf(req), slot, actorOf(req));
      await respond(res, 200, profile, 'File removed');
    } catch (error) { next(error); }
  }

  async setItemDocument(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { section, itemId } = itemDocumentParamSchema.parse(req.params);
      const profile = await service.setItemDocument(await targetOf(req), section, itemId, uploadedFile(req), actorOf(req));
      await respond(res, 200, profile, 'Document uploaded');
    } catch (error) { next(error); }
  }

  async removeItemDocument(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { section, itemId } = itemDocumentParamSchema.parse(req.params);
      const profile = await service.removeItemDocument(await targetOf(req), section, itemId, actorOf(req));
      await respond(res, 200, profile, 'Document removed');
    } catch (error) { next(error); }
  }

  async addLocationPhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { itemId } = locationPhotoParamSchema.parse(req.params);
      const profile = await service.addLocationPhoto(await targetOf(req), itemId, uploadedFile(req), actorOf(req));
      await respond(res, 200, profile, 'Photo added');
    } catch (error) { next(error); }
  }

  async removeLocationPhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { itemId, photoIndex } = locationPhotoParamSchema.parse(req.params);
      const profile = await service.removeLocationPhoto(await targetOf(req), itemId, photoIndex ?? -1, actorOf(req));
      await respond(res, 200, profile, 'Photo removed');
    } catch (error) { next(error); }
  }
}
