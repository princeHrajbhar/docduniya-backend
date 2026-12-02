import rateLimit from 'express-rate-limit';
import type { Request, Response } from 'express';

const rateLimitHandler = (_req: Request, res: Response): void => {
  res.status(429).json({
    success: false,
    status: 'fail',
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many requests. Please try again later.',
  });
};

const shared = {
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  handler: rateLimitHandler,
  ipv6Subnet: 56,
};

export const globalApiLimiter = rateLimit({
  ...shared,
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.API_RATE_LIMIT_MAX || 600),
  skip: (req) => req.path === '/health' || req.method === 'OPTIONS',
});

export const publicWriteLimiter = rateLimit({
  ...shared,
  windowMs: 60 * 60 * 1000,
  limit: 40,
});

export const uploadLimiter = rateLimit({
  ...shared,
  windowMs: 60 * 60 * 1000,
  limit: 60,
});

export const interactionLimiter = rateLimit({
  ...shared,
  windowMs: 10 * 60 * 1000,
  limit: 120,
});

export const loginLimiter = rateLimit({
  ...shared,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
});

export const otpLimiter = rateLimit({
  ...shared,
  windowMs: 10 * 60 * 1000,
  limit: 5,
});

export const authLimiter = rateLimit({
  ...shared,
  windowMs: 15 * 60 * 1000,
  limit: 30,
});

export const resetPasswordLimiter = rateLimit({
  ...shared,
  windowMs: 30 * 60 * 1000,
  limit: 3,
});
