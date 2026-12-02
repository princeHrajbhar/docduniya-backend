import type { NextFunction, Request, Response } from 'express';
import type { AuthRequest } from '../../middlewares/auth.middleware.js';
import { UserService } from './user.service.js';
import { createXlsxWorkbook } from '../../utils/xlsx.js';
import {
  emailParamSchema,
  idParamSchema,
  sessionParamSchema,
  userQuerySchema,
} from './user.validator.js';
import type {
  CreateUserInput,
  UpdateUserInput,
} from './user.validator.js';

const userService = new UserService();

export class UserController {
  async createUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = await userService.createUser(
        req.body as CreateUserInput,
        req.user!.userId,
      );

      res.status(201).json({
        success: true,
        data: user,
        message: user.onboardingEmailSent
          ? 'User created and a secure password-setup link was sent by email. If it is not in the inbox, check the spam or junk folder.'
          : 'User created, but the onboarding email could not be sent. Check the SMTP configuration.',
      });
    } catch (error) {
      next(error);
    }
  }

  async getUsers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const validatedQuery = userQuerySchema.parse(req.query);
      const result = await userService.getUsers(validatedQuery);

      res.status(200).json({
        success: true,
        data: result.users,
        pagination: result.pagination,
      });
    } catch (error) {
      next(error);
    }
  }


  async exportUsers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = userQuerySchema.parse({ ...req.query, page: 1, limit: 100 });
      const users = await userService.getUsersForExport(query);
      const workbook = createXlsxWorkbook('Users', [
        'Email', 'Role', 'Verified', 'Password change required', 'Failed login attempts',
        'Locked until', 'Created at', 'Updated at',
      ], users.map((user) => [
        user.email, user.role, user.isVerified, user.mustChangePassword, user.failedLoginAttempts,
        user.lockedUntil, user.createdAt, user.updatedAt,
      ]));
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="quantumfinix-users-${new Date().toISOString().slice(0, 10)}.xlsx"`);
      res.status(200).send(workbook);
    } catch (error) {
      next(error);
    }
  }

  async getUserById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const user = await userService.getUserById(id);

      res.status(200).json({ success: true, data: user });
    } catch (error) {
      next(error);
    }
  }

  async updateUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const user = await userService.updateUser(
        id,
        req.body as UpdateUserInput,
        req.user!.userId,
      );

      res.status(200).json({
        success: true,
        data: user,
        message: user.notificationEmailSent
          ? 'User updated and the account notification was sent by email. If it is not in the inbox, check the spam or junk folder.'
          : 'User updated, but the notification email could not be sent.',
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const result = await userService.deleteUser(id, req.user!.userId);

      res.status(200).json({
        success: true,
        message: result.message,
        data: { id: result.id },
      });
    } catch (error) {
      next(error);
    }
  }

  async setVerification(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const { isVerified } = req.body as { isVerified: boolean };
      const user = await userService.setVerification(id, isVerified, req.user!.userId);

      res.status(200).json({
        success: true,
        data: user,
        message: `User verification set to ${user.isVerified}`,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserSessions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const sessions = await userService.getUserSessions(id);
      res.status(200).json({ success: true, data: sessions });
    } catch (error) {
      next(error);
    }
  }

  async revokeUserSession(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id, sessionId } = sessionParamSchema.parse(req.params);
      const data = await userService.revokeUserSession(id, sessionId, req.user!.userId);
      res.status(200).json({ success: true, data, message: 'Session revoked successfully' });
    } catch (error) {
      next(error);
    }
  }

  async revokeAllUserSessions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const data = await userService.revokeAllUserSessions(id, req.user!.userId);
      res.status(200).json({
        success: true,
        data,
        message: `${data.revokedCount} session(s) revoked`,
      });
    } catch (error) {
      next(error);
    }
  }

  async checkLockStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { email } = emailParamSchema.parse(req.params);
      const lockStatus = await userService.getLockStatus(email);

      res.status(200).json({ success: true, data: lockStatus });
    } catch (error) {
      next(error);
    }
  }

  async unlockUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = idParamSchema.parse(req.params);
      const user = await userService.unlockUser(id, req.user!.userId);

      res.status(200).json({
        success: true,
        data: user,
        message: 'User unlocked successfully',
      });
    } catch (error) {
      next(error);
    }
  }
}