import type { NextFunction, Request, Response } from 'express';
import { isIpBlocked } from '../modules/security/ipBlock.service.js';

export async function enforceIpBlock(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.method === 'OPTIONS' || req.path === '/health') return next();
    if (await isIpBlocked(req.ip || req.socket.remoteAddress || '')) {
      res.status(403).json({ success: false, status: 'fail', code: 'IP_BLOCKED', message: 'Access from this network address is blocked.' });
      return;
    }
    next();
  } catch (error) {
    // Security storage failures should be visible rather than silently bypassed.
    next(error);
  }
}
