import type { NextFunction, Request, Response } from 'express';
import { ALL_PERMISSIONS, PERMISSION_GROUPS } from './permission.constants.js';
import { RoleService } from './role.service.js';
import { createRoleSchema, roleIdSchema, updateRoleSchema } from './role.validation.js';

const service = new RoleService();

export class RoleController {
  async assignable(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const roles = await service.list();
      res.json({
        success: true,
        data: roles
          .filter((role) => role.isAssignable)
          .map((role) => ({ id: role.id, name: role.name, slug: role.slug, isSystem: role.isSystem })),
      });
    } catch (error) { next(error); }
  }

  async list(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json({ success: true, data: await service.list(), permissions: PERMISSION_GROUPS });
    } catch (error) { next(error); }
  }

  async permissionCatalog(_req: Request, res: Response): Promise<void> {
    res.json({ success: true, data: PERMISSION_GROUPS, keys: ALL_PERMISSIONS });
  }

  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const item = await service.create(createRoleSchema.parse(req.body));
      res.status(201).json({ success: true, data: item, message: 'Role created' });
    } catch (error) { next(error); }
  }

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = roleIdSchema.parse(req.params);
      const item = await service.update(id, updateRoleSchema.parse(req.body));
      res.json({ success: true, data: item, message: 'Role updated' });
    } catch (error) { next(error); }
  }

  async remove(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = roleIdSchema.parse(req.params);
      await service.remove(id);
      res.json({ success: true, message: 'Role deleted' });
    } catch (error) { next(error); }
  }
}
