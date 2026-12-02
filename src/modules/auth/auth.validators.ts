import { z } from 'zod';

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Z]/, 'Must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Must contain at least one number')
  .regex(/[^A-Za-z0-9]/, 'Must contain at least one special character');

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Invalid email format')
  .max(254, 'Email too long');

const otpField = z
  .string()
  .trim()
  .length(6, 'OTP must be exactly 6 digits')
  .regex(/^\d{6}$/, 'OTP must be numeric');

const resetTokenSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/i, 'Invalid reset token');

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

/** POST /admin/register (super-admin only). The password is a temporary one; the admin must change it. */
export const adminRegisterSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    role: z.enum(['admin', 'super-admin']).default('admin'),
  })
  .strict();

export const verifyOtpSchema = z.object({
  email: emailSchema,
  otp: otpField,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password cannot be empty').max(128),
});

export const googleAuthSchema = z.object({
  credential: z.string().trim().min(100, 'Google credential is required').max(10_000),
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

// Preferred API: { token, email, newPassword }.
// The legacy resetUrl shape remains supported during migration.
export const resetPasswordSchema = z.union([
  z.object({
    token: resetTokenSchema,
    email: emailSchema,
    newPassword: passwordSchema,
  }),
  z.object({
    resetUrl: z.string().url('Reset URL must be valid'),
    newPassword: passwordSchema,
  }),
]);

export const resendOtpSchema = z.object({
  email: emailSchema,
  type: z.enum(['REGISTER', 'RESET_PASSWORD']),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must differ from current password',
    path: ['newPassword'],
  });
