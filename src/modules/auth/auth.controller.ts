import type { Request, Response, NextFunction, CookieOptions } from 'express';
import * as authService from './auth.service.js';
import type { AuthRequest } from '../../middlewares/auth.middleware.js';
import { UserService } from '../user/user.service.js';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import { getRolePermissions } from '../access-control/role.service.js';

const isProduction = process.env.NODE_ENV === 'production';
const sameSite = resolveSameSite(process.env.AUTH_COOKIE_SAME_SITE);
const cookieDomain = process.env.AUTH_COOKIE_DOMAIN?.trim() || undefined;

const baseCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: isProduction || sameSite === 'none',
  sameSite,
  path: '/',
  ...(cookieDomain ? { domain: cookieDomain } : {}),
};

const accessCookieOptions: CookieOptions = {
  ...baseCookieOptions,
  maxAge: 15 * 60 * 1000,
};

const refreshCookieOptions: CookieOptions = {
  ...baseCookieOptions,
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

const clearCookieOptions: CookieOptions = { ...baseCookieOptions };
const userService = new UserService();

export const register = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const result = await authService.registerUser(req.body);
    res.status(201).json({
      success: true,
      message: 'Registration successful. Please check your email for the OTP. If it is not in your inbox, check the spam or junk folder.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const verifyOtpController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const result = await authService.verifyOTP(req.body);
    res.status(200).json({
      success: true,
      message: 'Email verified successfully',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const resendOtpController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { email, type } = req.body;
    const result = await authService.resendOtp(email, type);
    res.status(200).json({ success: true, message: result.message });
  } catch (error) {
    next(error);
  }
};

export const loginController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { email, password } = req.body;
    const { accessToken, refreshToken } = await authService.loginUser(email, password, {
      userAgent: req.get('user-agent'),
      ip: req.ip || req.socket.remoteAddress,
    });

    res.cookie('accessToken', accessToken, accessCookieOptions);
    res.cookie('refreshToken', refreshToken, refreshCookieOptions);

    res.status(200).json({
      success: true,
      message: 'Logged in successfully',
      // Kept for clients using Authorization: Bearer <token>.
      data: { accessToken },
    });
  } catch (error) {
    next(error);
  }
};

export const googleLoginController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { accessToken, refreshToken } = await authService.loginWithGoogle(req.body.credential, {
      userAgent: req.get('user-agent'),
      ip: req.ip || req.socket.remoteAddress,
    });

    res.cookie('accessToken', accessToken, accessCookieOptions);
    res.cookie('refreshToken', refreshToken, refreshCookieOptions);

    res.status(200).json({
      success: true,
      message: 'Signed in with Google successfully',
      data: { accessToken },
    });
  } catch (error) {
    next(error);
  }
};

export const refreshController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const token = req.cookies?.refreshToken;
    if (typeof token !== 'string' || !token) {
      throw new AppError('No refresh token provided', 401, ErrorCode.TOKEN_INVALID);
    }

    const { newAccessToken, newRefreshToken } = await authService.refreshTokenService(token);

    res.cookie('accessToken', newAccessToken, accessCookieOptions);
    res.cookie('refreshToken', newRefreshToken, refreshCookieOptions);

    res.status(200).json({
      success: true,
      message: 'Tokens refreshed',
      data: { accessToken: newAccessToken },
    });
  } catch (error) {
    next(error);
  }
};

export const logoutController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const token = req.cookies?.refreshToken;
    if (typeof token === 'string' && token) {
      await authService.logoutService(token);
    }

    clearAuthCookies(res);
    res.status(200).json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    next(error);
  }
};

export const logoutAllController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    await authService.logoutAllService(req.user!.userId);
    clearAuthCookies(res);
    res.status(200).json({ success: true, message: 'Logged out from all devices' });
  } catch (error) {
    next(error);
  }
};

export const forgotPasswordController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const result = await authService.forgotPassword(req.body.email);
    res.status(200).json({ success: true, message: result.message });
  } catch (error) {
    next(error);
  }
};

export const resetPasswordController = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const result = await authService.resetPassword(req.body);
    clearAuthCookies(res);
    res.status(200).json({ success: true, message: result.message });
  } catch (error) {
    next(error);
  }
};

export const changePasswordController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const result = await authService.changePassword({
      userId: req.user!.userId,
      sessionId: req.user!.sessionId,
      currentPassword: req.body.currentPassword,
      newPassword: req.body.newPassword,
    });

    res.status(200).json({ success: true, message: result.message });
  } catch (error) {
    next(error);
  }
};

export const getSessionsController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const sessions = await authService.getActiveSessions(req.user!.userId);
    res.status(200).json({ success: true, data: { sessions } });
  } catch (error) {
    next(error);
  }
};

export const meController = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const user = await userService.getUserById(req.user!.userId);
    const permissions = await getRolePermissions(user.role);
    res.status(200).json({
      success: true,
      data: {
        userId: user._id,
        email: user.email,
        role: user.role,
        isVerified: user.isVerified,
        mustChangePassword: user.mustChangePassword === true,
        permissions,
      },
    });
  } catch (error) {
    next(error);
  }
};

function clearAuthCookies(res: Response): void {
  res.clearCookie('accessToken', clearCookieOptions);
  res.clearCookie('refreshToken', clearCookieOptions);
}

function resolveSameSite(value?: string): CookieOptions['sameSite'] {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'strict' || normalized === 'lax' || normalized === 'none') {
    return normalized;
  }

  // Use AUTH_COOKIE_SAME_SITE=none only for a genuinely cross-site frontend.
  return 'lax';
}
