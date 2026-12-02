import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { verifyAccessToken } from '../modules/auth/auth.jwt.js';
import { Session } from '../modules/auth/auth.model.js';
import type { UserRole } from '../modules/auth/auth.model.js';
import { AppError, ErrorCode } from '../errors/AppError.js';
import { getRolePermissions } from '../modules/access-control/role.service.js';
import type { Permission } from '../modules/access-control/permission.constants.js';

export interface AuthRequest extends Request {
  user?: {
    userId: string;
    role: UserRole;
    sessionId: string;
    permissions: Permission[];
  };
}

export const protect = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const token = extractAccessToken(req);

    if (!token) {
      next(new AppError('Authentication required', 401, ErrorCode.TOKEN_INVALID));
      return;
    }

    const decoded = verifyAccessToken(token);

    if (!mongoose.isValidObjectId(decoded.sessionId)) {
      next(new AppError('Invalid token', 401, ErrorCode.TOKEN_INVALID));
      return;
    }

    // JWT validity alone is insufficient: logout, logout-all, and password reset
    // must revoke access immediately rather than waiting up to 15 minutes.
    const activeSession = await Session.exists({
      _id: decoded.sessionId,
      userId: decoded.userId,
      expiresAt: { $gt: new Date() },
    });

    if (!activeSession) {
      next(new AppError('Session expired or revoked', 401, ErrorCode.SESSION_NOT_FOUND));
      return;
    }

    const permissions = decoded.role === 'super-admin'
      ? await getRolePermissions('super-admin')
      : await getRolePermissions(decoded.role);

    req.user = { ...decoded, permissions };
    next();
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      next(new AppError('Session expired, please log in again', 401, ErrorCode.TOKEN_EXPIRED));
      return;
    }

    if (err instanceof jwt.JsonWebTokenError) {
      next(new AppError('Invalid token', 401, ErrorCode.TOKEN_INVALID));
      return;
    }

    next(err);
  }
};

export const authorize = (...roles: UserRole[]) => {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user || (req.user.role !== 'super-admin' && !roles.includes(req.user.role))) {
      next(new AppError('Insufficient permissions', 403, ErrorCode.FORBIDDEN));
      return;
    }

    next();
  };
};

export const requirePermission = (permission: Permission) => {
  return async (req: AuthRequest, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        next(new AppError('Authentication required', 401, ErrorCode.TOKEN_INVALID));
        return;
      }
      if (req.user.role === 'super-admin' || req.user.permissions.includes(permission)) {
        next();
        return;
      }
      if (!req.user.permissions.includes(permission)) {
        next(new AppError('Insufficient permissions', 403, ErrorCode.FORBIDDEN));
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
};

function extractAccessToken(req: Request): string | undefined {
  const authorization = req.get('authorization');

  if (authorization) {
    const [scheme, token] = authorization.trim().split(/\s+/, 2);
    if (scheme?.toLowerCase() === 'bearer' && token) return token;
  }

  const cookieToken = req.cookies?.accessToken;
  return typeof cookieToken === 'string' && cookieToken.length > 0 ? cookieToken : undefined;
}
