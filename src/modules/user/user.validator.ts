import { z } from 'zod';
import { DEFAULT_USER_ROLE } from '../auth/auth.model.js';

// Keep this policy aligned with auth.validators.ts.
const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Z]/, 'Must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Must contain at least one number')
  .regex(/[^A-Za-z0-9]/, 'Must contain at least one special character');

const roleSchema = z.string().trim().toLowerCase().min(2).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid role slug');

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Invalid email format')
  .max(254, 'Email too long');

export const createUserSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    role: roleSchema.optional().default(DEFAULT_USER_ROLE),
    // Admin-created accounts bypass registration OTP and are immediately verified.
    isVerified: z.literal(true).optional().default(true),
  })
  .strict();

export const updateUserSchema = z
  .object({
    email: emailSchema.optional(),
    password: passwordSchema.optional(),
    isVerified: z.boolean().optional(),
    role: roleSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field is required',
  });

export const verificationSchema = z
  .object({
    isVerified: z.boolean(),
  })
  .strict();

export const userQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    role: roleSchema.optional(),
    isVerified: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    search: z.string().trim().max(254).optional(),
  })
  .strict();

export const idParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId'),
});

export const sessionParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid user ObjectId'),
  sessionId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ObjectId'),
});

export const emailParamSchema = z.object({
  email: emailSchema,
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UserQueryInput = z.infer<typeof userQuerySchema>;