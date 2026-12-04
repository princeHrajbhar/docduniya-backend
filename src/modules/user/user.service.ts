import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import type { FilterQuery } from 'mongoose';
import { DEFAULT_USER_ROLE, OTP, Session, User } from '../auth/auth.model.js';
import type { IUser } from '../auth/auth.model.js';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import { logger } from '../../config/Logger.js';
import { sendEmail } from '../../email/email.service.js';
import { accountUpdatedTemplate, adminCreatedAccountTemplate } from '../../email/utils/emailTemplate.js';
import type { CreateUserInput, UpdateUserInput, UserQueryInput } from './user.validator.js';
import { roleExists } from '../access-control/role.service.js';
import { deletePatientProfileForUser } from '../Patient/patient-profile/patientProfile.service.js';
import { deleteDoctorProfileForUser } from '../doctor/doctor-profile/doctorProfile.service.js';
import { deleteOrganizationsForOwner } from '../doctor/doctor-organization/organization.service.js';

// Must remain equal to the auth service cost so all passwords use the same hashing policy.
const BCRYPT_ROUNDS = 12;
const ADMIN_PASSWORD_SETUP_EXPIRY_MS = 24 * 60 * 60 * 1000;

export class UserService {
  async createUser(data: CreateUserInput, actorUserId: string) {
    await assertRoleAssignmentAllowed(data.role, actorUserId);
    const existingUser = await User.exists({ email: data.email });
    if (existingUser) {
      throw new AppError('User with this email already exists', 409, ErrorCode.USER_EXISTS);
    }

    const hashedPassword = await bcrypt.hash(data.password, BCRYPT_ROUNDS);

    try {
      const user = await User.create({
        email: data.email,
        password: hashedPassword,
        role: data.role,
        isVerified: true,
        mustChangePassword: true,
        failedLoginAttempts: 0,
      });

      // Admin-created users are verified immediately and receive a one-time
      // password setup link. Plaintext passwords are never sent by email.
      await OTP.deleteMany({ email: data.email, type: { $in: ['REGISTER', 'RESET_PASSWORD'] } });
      const rawToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = await bcrypt.hash(rawToken, BCRYPT_ROUNDS);
      await OTP.create({
        email: data.email,
        otp: hashedToken,
        type: 'RESET_PASSWORD',
        expiresAt: new Date(Date.now() + ADMIN_PASSWORD_SETUP_EXPIRY_MS),
      });

      const frontendUrl = process.env.FRONTEND_URL?.trim() || 'http://localhost:3000';
      const passwordSetupUrl = new URL('/reset-password', frontendUrl);
      passwordSetupUrl.searchParams.set('token', rawToken);
      passwordSetupUrl.searchParams.set('email', data.email);

      let onboardingEmailSent = false;
      try {
        await sendEmail({
          to: data.email,
          senderPurpose: 'auth',
          subject: 'Your QuantumFinix account has been created',
          template: 'admin-created-account',
          html: adminCreatedAccountTemplate({
            email: data.email,
            passwordSetupUrl: passwordSetupUrl.toString(),
            role: data.role,
          }),
        });
        onboardingEmailSent = true;
      } catch (emailError) {
        logger.error(
          { emailError, actorUserId, userId: user._id, email: user.email },
          'Admin-created user saved, but onboarding email could not be sent',
        );
      }

      logger.info(
        { actorUserId, userId: user._id, email: user.email, role: user.role, onboardingEmailSent },
        'User created by admin',
      );

      return {
        ...normalizeAdminUser(sanitizeUser(user.toObject())),
        onboardingEmailSent,
      };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError('User with this email already exists', 409, ErrorCode.USER_EXISTS);
      }
      throw error;
    }
  }

  async getUsers(query: UserQueryInput) {
    const { page, limit, role, isVerified, search } = query;
    const filter: FilterQuery<IUser> = {};

    if (role !== undefined) filter.role = role;
    if (isVerified !== undefined) filter.isVerified = isVerified;
    if (search) filter.email = { $regex: escapeRegExp(search), $options: 'i' };

    const skip = (page - 1) * limit;
    const [users, total] = await Promise.all([
      User.find(filter)
        .select('-password')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    return {
      users: users.map((user) => normalizeAdminUser(user)),
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    };
  }


  async getUsersForExport(query: UserQueryInput) {
    const filter: FilterQuery<IUser> = {};
    if (query.role !== undefined) filter.role = query.role;
    if (query.isVerified !== undefined) filter.isVerified = query.isVerified;
    if (query.search) filter.email = { $regex: escapeRegExp(query.search), $options: 'i' };
    return User.find(filter)
      .select('-password')
      .sort({ createdAt: -1, _id: -1 })
      .limit(50_000)
      .lean();
  }

  async getUserById(id: string) {
    const user = await User.findById(id).select('-password').lean();
    if (!user) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }
    return normalizeAdminUser(user);
  }

  async getUserByEmail(email: string) {
    const user = await User.findOne({ email }).select('-password').lean();
    if (!user) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }
    return normalizeAdminUser(user);
  }

  async updateUser(id: string, data: UpdateUserInput, actorUserId: string) {
    await assertCanManageAccount(id, actorUserId);
    const currentUser = await User.findById(id);
    if (!currentUser) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    assertSafeSelfUpdate(currentUser._id.toString(), actorUserId, currentUser.role, data);
    if (data.role !== undefined) await assertRoleAssignmentAllowed(data.role, actorUserId);
    await assertLastSuperAdminIsPreserved(currentUser, data);

    if (data.email && data.email !== currentUser.email) {
      const existingUser = await User.exists({ email: data.email, _id: { $ne: currentUser._id } });
      if (existingUser) {
        throw new AppError('Email already in use', 409, ErrorCode.USER_EXISTS);
      }
    }

    const updateData: Record<string, unknown> = {};
    if (data.email !== undefined) updateData.email = data.email;
    if (data.role !== undefined) updateData.role = data.role;
    if (data.isVerified !== undefined) updateData.isVerified = data.isVerified;
    if (data.password !== undefined) {
      updateData.password = await bcrypt.hash(data.password, BCRYPT_ROUNDS);
      updateData.mustChangePassword = true;
      updateData.failedLoginAttempts = 0;
    }

    const shouldInvalidateSessions =
      data.password !== undefined ||
      data.email !== undefined ||
      data.role !== undefined ||
      data.isVerified === false;

    try {
      const user = await User.findByIdAndUpdate(
        id,
        {
          $set: updateData,
          ...(data.password !== undefined
            ? { $unset: { lockedUntil: 1, lastFailedLoginAt: 1 } }
            : {}),
        },
        { new: true, runValidators: true },
      )
        .select('-password')
        .lean();

      if (!user) {
        throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
      }

      const cleanupTasks: Promise<unknown>[] = [];
      if (shouldInvalidateSessions) {
        cleanupTasks.push(Session.deleteMany({ userId: currentUser._id }).exec());
      }

      if (data.email !== undefined && data.email !== currentUser.email) {
        cleanupTasks.push(
          OTP.deleteMany({ email: { $in: [currentUser.email, data.email] } }).exec(),
        );
      } else if (data.isVerified === true) {
        cleanupTasks.push(
          OTP.deleteMany({ email: currentUser.email, type: 'REGISTER' }).exec(),
        );
      }

      await Promise.all(cleanupTasks);

      const changedFields = Object.keys(data);
      const notificationRecipients = [...new Set([
        user.email,
        ...(data.email !== undefined && data.email !== currentUser.email ? [currentUser.email] : []),
      ])];
      let notificationEmailsSent = 0;
      for (const recipient of notificationRecipients) {
        try {
          await sendEmail({
            to: recipient,
            senderPurpose: 'auth',
            subject: 'Your QuantumFinix account was updated',
            template: 'account-updated',
            html: accountUpdatedTemplate({
              email: user.email,
              previousEmail: data.email !== undefined ? currentUser.email : undefined,
              role: user.role,
              changedFields,
              passwordChanged: data.password !== undefined,
            }),
          });
          notificationEmailsSent += 1;
        } catch (emailError) {
          logger.error(
            { emailError, actorUserId, userId: currentUser._id, recipient },
            'User updated, but an account notification email could not be sent',
          );
        }
      }
      const notificationEmailSent = notificationEmailsSent === notificationRecipients.length;

      logger.info(
        {
          actorUserId,
          userId: currentUser._id,
          fields: changedFields,
          notificationEmailsSent,
          notificationRecipientCount: notificationRecipients.length,
        },
        'User updated by admin',
      );

      return {
        ...normalizeAdminUser(user),
        notificationEmailSent,
        notificationEmailsSent,
      };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError('Email already in use', 409, ErrorCode.USER_EXISTS);
      }
      throw error;
    }
  }

  async deleteUser(id: string, actorUserId: string) {
    if (id === actorUserId) {
      throw new AppError('You cannot delete your own admin account', 400, ErrorCode.BAD_REQUEST);
    }

    await assertCanManageAccount(id, actorUserId);
    const user = await User.findById(id);
    if (!user) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    await assertLastSuperAdminIsPreserved(user, { role: DEFAULT_USER_ROLE });

    const deleted = await User.deleteOne({ _id: user._id });
    if (deleted.deletedCount !== 1) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    await Promise.all([
      Session.deleteMany({ userId: user._id }),
      OTP.deleteMany({ email: user.email }),
      deletePatientProfileForUser(String(user._id), actorUserId),
      deleteDoctorProfileForUser(String(user._id), actorUserId),
      deleteOrganizationsForOwner(String(user._id), actorUserId),
    ]);

    logger.info(
      { actorUserId, userId: user._id, email: user.email },
      'User and dependent session, patient profile, doctor profile and organization records deleted by admin',
    );
    return { message: 'User deleted successfully', id };
  }

  async setVerification(id: string, isVerified: boolean, actorUserId: string) {
    if (id === actorUserId && !isVerified) {
      throw new AppError('You cannot unverify your own admin account', 400, ErrorCode.BAD_REQUEST);
    }

    await assertCanManageAccount(id, actorUserId);
    const user = await User.findById(id);
    if (!user) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    await assertLastSuperAdminIsPreserved(user, { isVerified });

    user.isVerified = isVerified;
    await user.save();

    if (isVerified) {
      await OTP.deleteMany({ email: user.email, type: 'REGISTER' });
    } else {
      await Session.deleteMany({ userId: user._id });
    }

    logger.info(
      { actorUserId, userId: user._id, isVerified },
      'User verification changed by admin',
    );

    return normalizeAdminUser(sanitizeUser(user.toObject()));
  }

  async getUserSessions(id: string) {
    await this.getUserById(id);
    const sessions = await Session.find({ userId: id, expiresAt: { $gt: new Date() } })
      .select('-refreshTokenHash')
      .sort({ lastUsedAt: -1, createdAt: -1 })
      .lean();

    return sessions.map((session) => ({
      ...session,
      id: String(session._id),
      expired: session.expiresAt <= new Date(),
    }));
  }

  async revokeUserSession(id: string, sessionId: string, actorUserId: string) {
    await assertCanManageAccount(id, actorUserId);
    await this.getUserById(id);
    const deleted = await Session.deleteOne({ _id: sessionId, userId: id });
    if (deleted.deletedCount !== 1) {
      throw new AppError('Session not found', 404, ErrorCode.SESSION_NOT_FOUND);
    }
    logger.info({ actorUserId, userId: id, sessionId }, 'User session revoked by admin');
    return { id: sessionId };
  }

  async revokeAllUserSessions(id: string, actorUserId: string) {
    await assertCanManageAccount(id, actorUserId);
    await this.getUserById(id);
    const result = await Session.deleteMany({ userId: id });
    logger.info(
      { actorUserId, userId: id, revokedCount: result.deletedCount },
      'All user sessions revoked by admin',
    );
    return { revokedCount: result.deletedCount };
  }

  async getLockStatus(email: string) {
    const user = await User.findOne({ email })
      .select('email failedLoginAttempts lockedUntil lastFailedLoginAt')
      .lean();

    if (!user) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    const isLocked = Boolean(user.lockedUntil && user.lockedUntil > new Date());
    return {
      email: user.email,
      isLocked,
      lockedUntil: isLocked ? user.lockedUntil : null,
      failedLoginAttempts: user.failedLoginAttempts,
      lastFailedLoginAt: user.lastFailedLoginAt ?? null,
    };
  }

  async unlockUser(id: string, actorUserId: string) {
    await assertCanManageAccount(id, actorUserId);
    const user = await User.findByIdAndUpdate(
      id,
      {
        $set: { failedLoginAttempts: 0 },
        $unset: { lockedUntil: 1, lastFailedLoginAt: 1 },
      },
      { new: true, runValidators: true },
    )
      .select('-password')
      .lean();

    if (!user) {
      throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    logger.info({ actorUserId, userId: id }, 'User unlocked by admin');
    return normalizeAdminUser(user);
  }
}

function normalizeAdminUser<T extends Record<string, unknown>>(user: T) {
  const rawId = user.id ?? user._id;
  const failedLoginAttempts = Number(user.failedLoginAttempts);

  return {
    ...user,
    ...(rawId !== undefined && rawId !== null ? { id: String(rawId) } : {}),
    role: typeof user.role === 'string' && user.role ? user.role : DEFAULT_USER_ROLE,
    isVerified: user.isVerified === true,
    failedLoginAttempts: Number.isFinite(failedLoginAttempts)
      ? failedLoginAttempts
      : 0,
  };
}

function sanitizeUser<T extends { password?: unknown }>(user: T): Omit<T, 'password'> {
  const { password: _password, ...safeUser } = user;
  return safeUser;
}

function assertSafeSelfUpdate(
  targetUserId: string,
  actorUserId: string,
  currentRole: string,
  data: UpdateUserInput,
): void {
  if (targetUserId !== actorUserId) return;

  if (currentRole === 'super-admin' && data.role !== undefined && data.role !== 'super-admin') {
    throw new AppError('You cannot remove your own Super Admin role', 400, ErrorCode.BAD_REQUEST);
  }

  if (data.isVerified === false) {
    throw new AppError('You cannot unverify your own account', 400, ErrorCode.BAD_REQUEST);
  }
}

/** Super Admin accounts can only be changed by a Super Admin, so an Admin cannot take one over. */
async function assertCanManageAccount(targetUserId: string, actorUserId: string): Promise<void> {
  const target = await User.findById(targetUserId).select('role').lean();
  if (target?.role !== 'super-admin') return;
  const actor = await User.findById(actorUserId).select('role').lean();
  if (actor?.role !== 'super-admin') {
    throw new AppError(
      'Only a Super Admin can manage a Super Admin account',
      403,
      ErrorCode.FORBIDDEN,
    );
  }
}

async function assertRoleAssignmentAllowed(role: string, actorUserId: string): Promise<void> {
  if (!(await roleExists(role))) {
    throw new AppError('Selected role does not exist or is not assignable', 400, ErrorCode.VALIDATION_ERROR);
  }
  if (role !== 'super-admin') return;
  const actor = await User.findById(actorUserId).select('role').lean();
  if (actor?.role !== 'super-admin') {
    throw new AppError(
      'Only a Super Admin can assign the Super Admin role',
      403,
      ErrorCode.FORBIDDEN,
    );
  }
}

async function assertLastSuperAdminIsPreserved(
  currentUser: IUser,
  changes: Partial<Pick<UpdateUserInput, 'role' | 'isVerified'>>,
): Promise<void> {
  const currentlyActiveOwner = currentUser.role === 'super-admin' && currentUser.isVerified;
  const nextRole = changes.role ?? currentUser.role;
  const nextVerified = changes.isVerified ?? currentUser.isVerified;
  const remainsActiveOwner = nextRole === 'super-admin' && nextVerified;

  if (!currentlyActiveOwner || remainsActiveOwner) return;

  const activeOwnerCount = await User.countDocuments({ role: 'super-admin', isVerified: true });
  if (activeOwnerCount <= 1) {
    throw new AppError('At least one verified Super Admin account must remain', 400, ErrorCode.BAD_REQUEST);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isDuplicateKeyError(error: unknown): error is { code: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}
