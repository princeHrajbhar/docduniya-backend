import type { NextFunction, Request, Response } from 'express';
import { DoctorDirectoryService } from './doctorDirectory.service.js';
import { toPublicDoctor } from './doctorDirectory.dto.js';
import { directoryDoctorParamSchema, directoryQuerySchema } from './doctorDirectory.validation.js';

const service = new DoctorDirectoryService();

export class DoctorDirectoryController {
  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = directoryQuerySchema.parse(req.query);
      const { rows, total } = await service.list(query);
      res.status(200).json({
        success: true,
        data: await Promise.all(rows.map(toPublicDoctor)),
        pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
      });
    } catch (error) { next(error); }
  }

  async get(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { doctorId } = directoryDoctorParamSchema.parse(req.params);
      res.status(200).json({ success: true, data: await toPublicDoctor(await service.get(doctorId)) });
    } catch (error) { next(error); }
  }
}
