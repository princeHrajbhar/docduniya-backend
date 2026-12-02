import { Router, type NextFunction, type Response } from 'express';
import * as authController from './auth.controller.js';
import { protect, type AuthRequest } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  loginLimiter,
  otpLimiter,
  authLimiter,
  resetPasswordLimiter,
} from '../../middlewares/rateLimiter.middleware.js';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import { USER_ROLES } from './auth.model.js';
import type { AuthPortal } from './auth.portals.js';
import {
  adminRegisterSchema,
  registerSchema,
  verifyOtpSchema,
  loginSchema,
  googleAuthSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  resendOtpSchema,
  changePasswordSchema,
} from './auth.validators.js';

/**
 * Separate entry points per kind of account:
 *
 *   /api/auth/patient/register | login | google   patient accounts
 *   /api/auth/doctor/register  | login | google   doctor accounts
 *   /api/auth/admin/login      | google           admin, super-admin and staff accounts
 *   /api/auth/admin/register                      super-admin only (creates admin accounts)
 *
 * A login point only accepts its own kind of account. Everything after sign-in (OTP
 * verification, refresh, logout, password reset, /me, sessions) is shared.
 */

const router = Router();

const superAdminOnly = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  next(
    req.user?.role === USER_ROLES.SUPER_ADMIN
      ? undefined
      : new AppError('Only a super-admin can create admin accounts', 403, ErrorCode.FORBIDDEN),
  );
};

function portalRoutes(portal: AuthPortal): Router {
  const r = Router();
  if (portal !== 'admin') {
    r.post('/register', otpLimiter, validate(registerSchema), authController.register(portal));
  }
  r.post('/login', loginLimiter, validate(loginSchema), authController.loginController(portal));
  r.post('/google', loginLimiter, validate(googleAuthSchema), authController.googleLoginController(portal));
  return r;
}

router.use('/patient', portalRoutes('patient'));
router.use('/doctor', portalRoutes('doctor'));
router.post('/admin/register', authLimiter, protect, superAdminOnly, validate(adminRegisterSchema), authController.registerAdmin);
router.use('/admin', portalRoutes('admin'));

// The old single entry points answer with where to go now.
router.post('/register', authController.retiredEndpoint('register'));
router.post('/login', authController.retiredEndpoint('login'));
router.post('/google', authController.retiredEndpoint('google'));

// ---------------------------------------------------------------------------
// Shared by every kind of account
// ---------------------------------------------------------------------------
router.post(
  '/verify-otp',
  authLimiter,
  validate(verifyOtpSchema),
  authController.verifyOtpController,
);
router.post(
  '/resend-otp',
  otpLimiter,
  validate(resendOtpSchema),
  authController.resendOtpController,
);
router.post('/refresh', authLimiter, authController.refreshController);
router.post('/logout', authLimiter, authController.logoutController);
router.post(
  '/forgot-password',
  otpLimiter,
  validate(forgotPasswordSchema),
  authController.forgotPasswordController,
);
router.post(
  '/reset-password',
  resetPasswordLimiter,
  validate(resetPasswordSchema),
  authController.resetPasswordController,
);

router.get('/me', protect, authController.meController);
router.get('/sessions', protect, authController.getSessionsController);
router.post('/logout-all', protect, authController.logoutAllController);
router.post(
  '/change-password',
  protect,
  validate(changePasswordSchema),
  authController.changePasswordController,
);

export default router;
