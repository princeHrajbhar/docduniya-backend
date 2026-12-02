import { z } from 'zod';
import { ALL_PERMISSIONS, type Permission } from './permission.constants.js';

const permissionSchema = z.custom<Permission>((value) => typeof value === 'string' && (ALL_PERMISSIONS as string[]).includes(value));
const roleSlugSchema = z.string().trim().toLowerCase().min(2).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: roleSlugSchema.optional(),
  description: z.string().trim().max(500).optional(),
  permissions: z.array(permissionSchema).max(ALL_PERMISSIONS.length).default([]),
}).strict();

export const updateRoleSchema = createRoleSchema.partial().extend({
  isAssignable: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one field is required' });

export const roleIdSchema = z.object({ id: z.string().regex(/^[0-9a-fA-F]{24}$/) });
