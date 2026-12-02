import { Router } from 'express';
import * as authController from './auth.controller.js';
import { protect } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  loginLimiter,
  otpLimiter,
  authLimiter,
  resetPasswordLimiter,
} from '../../middlewares/rateLimiter.middleware.js';
import {
  registerSchema,
  verifyOtpSchema,
  loginSchema,
  googleAuthSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  resendOtpSchema,
  changePasswordSchema,
} from './auth.validators.js';

const router = Router();

router.post('/register', otpLimiter, validate(registerSchema), authController.register);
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
router.post('/login', loginLimiter, validate(loginSchema), authController.loginController);
router.post(
  '/google',
  loginLimiter,
  validate(googleAuthSchema),
  authController.googleLoginController,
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
