import type { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../middlewares/auth.middleware.js';
import { IpBlockService } from './ipBlock.service.js';
import { createIpBlockSchema, ipBlockIdSchema, updateIpBlockSchema } from './ipBlock.validation.js';

const service = new IpBlockService();

export class IpBlockController {
  async list(_req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try { res.json({ success: true, data: await service.list() }); } catch (error) { next(error); }
  }
  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const input = createIpBlockSchema.parse(req.body);
      const item = await service.create(input, req.user!.userId, req.ip);
      res.status(201).json({ success: true, data: item, message: 'IP address blocked' });
    } catch (error) { next(error); }
  }
  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = ipBlockIdSchema.parse(req.params);
      const item = await service.update(id, updateIpBlockSchema.parse(req.body));
      res.json({ success: true, data: item, message: 'IP block updated' });
    } catch (error) { next(error); }
  }
  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = ipBlockIdSchema.parse(req.params);
      await service.remove(id);
      res.json({ success: true, message: 'IP block removed' });
    } catch (error) { next(error); }
  }
}
