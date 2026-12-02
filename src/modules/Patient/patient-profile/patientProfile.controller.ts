import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../middlewares/auth.middleware.js';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { PatientProfileService } from './patientProfile.service.js';
import {
  patientProfileIdSchema,
  patientProfileListSchema,
  type AdminCreatePatientProfileInput,
  type AdminUpdatePatientProfileInput,
  type CreatePatientProfileInput,
  type UpdatePatientProfileInput,
} from './patientProfile.validation.js';

const service = new PatientProfileService();

/** Field name of the multipart image upload for profile photos. */
export const PHOTO_FIELD = 'photo';

function uploadedPhoto(req: AuthRequest): Express.Multer.File {
  const files = Array.isArray(req.files) ? req.files : req.files?.[PHOTO_FIELD];
  const file = Array.isArray(files) ? files[0] : undefined;
  if (!file) throw new AppError(`An image file is required in the "${PHOTO_FIELD}" field`, 400, ErrorCode.BAD_REQUEST);
  return file;
}

export class PatientProfileController {
  // =========================================================================
  // Patient: own profile (/me)
  // =========================================================================

  async createOwn(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.createOwn(req.user!.userId, req.body as CreatePatientProfileInput);
      res.status(201).json({ success: true, message: 'Patient profile created', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async getOwn(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.getOwn(req.user!.userId);
      res.status(200).json({ success: true, data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async updateOwn(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.updateOwn(req.user!.userId, req.body as UpdatePatientProfileInput);
      res.status(200).json({ success: true, message: 'Patient profile updated', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async setOwnPhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.setOwnPhoto(req.user!.userId, uploadedPhoto(req));
      res.status(200).json({ success: true, message: 'Profile photo updated', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async removeOwnPhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.removeOwnPhoto(req.user!.userId);
      res.status(200).json({ success: true, message: 'Profile photo removed', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  // =========================================================================
  // Admin / super-admin: any profile (/admin)
  // =========================================================================

  async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = patientProfileListSchema.parse(req.query);
      const { profiles, total } = await service.list(query);
      res.status(200).json({
        success: true,
        data: await Promise.all(profiles.map((profile) => service.present(profile))),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.ceil(total / query.limit),
        },
      });
    } catch (error) { next(error); }
  }

  async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = patientProfileIdSchema.parse(req.params);
      const profile = await service.getById(id);
      res.status(200).json({ success: true, data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const profile = await service.createForUser(req.body as AdminCreatePatientProfileInput, req.user!.userId);
      res.status(201).json({ success: true, message: 'Patient profile created', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = patientProfileIdSchema.parse(req.params);
      const profile = await service.updateById(id, req.body as AdminUpdatePatientProfileInput, req.user!.userId);
      res.status(200).json({ success: true, message: 'Patient profile updated', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = patientProfileIdSchema.parse(req.params);
      await service.deleteById(id, req.user!.userId);
      res.status(200).json({ success: true, message: 'Patient profile deleted', data: { id } });
    } catch (error) { next(error); }
  }

  async setPhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = patientProfileIdSchema.parse(req.params);
      const profile = await service.setPhotoById(id, uploadedPhoto(req), req.user!.userId);
      res.status(200).json({ success: true, message: 'Profile photo updated', data: await service.present(profile) });
    } catch (error) { next(error); }
  }

  async removePhoto(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = patientProfileIdSchema.parse(req.params);
      const profile = await service.removePhotoById(id, req.user!.userId);
      res.status(200).json({ success: true, message: 'Profile photo removed', data: await service.present(profile) });
    } catch (error) { next(error); }
  }
}
