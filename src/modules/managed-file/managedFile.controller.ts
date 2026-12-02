import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../middlewares/auth.middleware.js';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import { ManagedFileService } from './managedFile.service.js';
import { PERMISSIONS } from '../access-control/permission.constants.js';
import {
  fileIdSchema,
  managedFileListSchema,
  updateManagedFileSeoSchema,
  uploadManagedFileSchema,
} from './managedFile.validation.js';

const service = new ManagedFileService();

function uploadedFile(req: AuthRequest): Express.Multer.File {
  const files = Array.isArray(req.files) ? req.files : req.files?.file;
  const file = Array.isArray(files) ? files[0] : undefined;
  if (!file) throw new AppError('File is required', 400, ErrorCode.BAD_REQUEST);
  return file;
}

function canManageFiles(req: AuthRequest): boolean {
  return Boolean(
    req.user &&
      (req.user.role === 'super-admin' || req.user.permissions.includes(PERMISSIONS.FILES_MANAGE)),
  );
}


export class ManagedFileController {
  async upload(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = uploadManagedFileSchema.parse(req.body);
      const file = await service.upload(uploadedFile(req), body, req.user!.userId, canManageFiles(req));
      res.status(201).json({ success: true, message: 'File uploaded successfully', data: await service.present(file) });
    } catch (error) { next(error); }
  }

  async mine(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = managedFileListSchema.parse(req.query);
      const result = await service.list(query, req.user!.userId, false);
      res.status(200).json({
        success: true,
        data: await Promise.all(result.files.map((file) => service.present(file))),
        pagination: { page: query.page, limit: query.limit, total: result.total, totalPages: Math.ceil(result.total / query.limit) },
      });
    } catch (error) { next(error); }
  }

  async adminList(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = managedFileListSchema.parse(req.query);
      const result = await service.list(query, req.user!.userId, true);
      res.status(200).json({
        success: true,
        data: await Promise.all(result.files.map((file) => service.present(file))),
        pagination: { page: query.page, limit: query.limit, total: result.total, totalPages: Math.ceil(result.total / query.limit) },
      });
    } catch (error) { next(error); }
  }

  async get(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = fileIdSchema.parse(req.params);
      const file = await service.get(id, req.user!.userId, canManageFiles(req));
      res.status(200).json({ success: true, data: await service.present(file) });
    } catch (error) { next(error); }
  }

  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = fileIdSchema.parse(req.params);
      await service.remove(id, req.user!.userId, canManageFiles(req));
      res.status(200).json({ success: true, message: 'File deleted successfully' });
    } catch (error) { next(error); }
  }

  async updateSeo(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = fileIdSchema.parse(req.params);
      const body = updateManagedFileSeoSchema.parse(req.body);
      const file = await service.updateSeo(id, body, req.user!.userId);
      res.status(200).json({ success: true, message: 'File SEO metadata updated successfully', data: await service.present(file) });
    } catch (error) { next(error); }
  }
}
