import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { OAuth2Client } from 'google-auth-library';
import { User, OTP, Session } from './auth.model.js';
import { PORTALS, portalOfRole, roleBelongsToPortal, type AuthPortal } from './auth.portals.js';
import type { OTPType } from './auth.model.js';
import { generateOTP, generateSecureToken } from './auth.utils.js';
import { sendEmail } from '../../email/email.service.js';
import { otpTemplate, resetPasswordTemplate } from '../../email/utils/emailTemplate.js';
import { generateAccessTokenForSession } from './auth.jwt.js';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import { logger } from '../../config/Logger.js';

const BCRYPT_ROUNDS = 12;
const OTP_EXPIRY_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 5;
const LOGIN_LOCK_ATTEMPTS = 10;
const LOGIN_LOCK_DURATION_MS = 15 * 60 * 1000;
const RESET_TOKEN_EXPIRY_MS = 5 * 60 * 1000;
const TOKEN_SEPARATOR = '.';
const googleClient = new OAuth2Client();

interface SessionMeta {
  userAgent?: string;
  ip?: string;
}

type ResetPasswordPayload =
  | { token: string; email: string; newPassword: string }
  | { resetUrl: string; newPassword: string };

export function buildToken(sessionId: string, secret: string): string {
  return `${sessionId}${TOKEN_SEPARATOR}${secret}`;
}

export function splitToken(token: string): [string, string] {
  if (!token) return ['', ''];
  const separatorIndex = token.indexOf(TOKEN_SEPARATOR);
  if (separatorIndex <= 0 || separatorIndex === token.length - 1) return ['', ''];

  return [token.slice(0, separatorIndex), token.slice(separatorIndex + 1)];
}

/** Self sign-up through the patient or doctor portal; the account gets that portal's role. */
export const registerUser = async (payload: { email: string; password: string }, portal: AuthPortal) => {
  const { email, password } = payload;
  const role = PORTALS[portal].registerRole;
  if (!role) {
    throw new AppError('Accounts of this kind cannot be registered here', 403, ErrorCode.FORBIDDEN);
  }
  const existingUser = await User.findOne({ email });

  if (existingUser?.isVerified) {
    const otherPortal = portalOfRole(existingUser.role);
    throw new AppError(
      otherPortal === portal
        ? 'User already exists'
        : `This email is already registered as a ${PORTALS[otherPortal].label} account`,
      409,
      ErrorCode.USER_EXISTS,
    );
  }

  await assertOtpCooldown(email, 'REGISTER');

  const [hashedPassword, otp] = await Promise.all([
    bcrypt.hash(password, BCRYPT_ROUNDS),
    Promise.resolve(generateOTP()),
  ]);
  const hashedOtp = await bcrypt.hash(otp, BCRYPT_ROUNDS);
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

  // An unverified earlier sign-up is replaced, including its role (it was never completed).
  await User.findOneAndUpdate(
    { email, isVerified: { $ne: true } },
    { $set: { email, password: hashedPassword, isVerified: false, role } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  await OTP.deleteMany({ email, type: 'REGISTER' });
  await Promise.all([
    OTP.create({ email, otp: hashedOtp, type: 'REGISTER', expiresAt }),
    sendEmail({ to: email, senderPurpose: 'auth', subject: 'Verify your account', template: 'account-verification', html: otpTemplate(otp) }),
  ]);

  logger.info({ email, portal }, 'Registration initiated — OTP sent');
  return { email, role };
};

export const verifyOTP = async (payload: { email: string; otp: string }) => {
  const { email, otp } = payload;
  const otpDoc = await OTP.findOne({ email, type: 'REGISTER' }).select('+otp');

  if (!otpDoc) {
    throw new AppError('OTP not found or expired', 400, ErrorCode.OTP_NOT_FOUND);
  }

  await assertOtpValid(otpDoc, otp);

  const user = await User.findOneAndUpdate(
    { email },
    { $set: { isVerified: true } },
    { new: true },
  );

  if (!user) {
    throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
  }

  await OTP.deleteOne({ _id: otpDoc._id });
  logger.info({ email }, 'Email verified successfully');

  return { id: user._id, email: user.email, isVerified: user.isVerified };
};

export const loginUser = async (
  email: string,
  password: string,
  meta: SessionMeta,
  portal: AuthPortal,
) => {
  const user = await User.findOne({ email }).select('+password');

  if (!user) {
    // Keep the missing-user path closer to bcrypt.compare timing.
    await bcrypt.hash(password, BCRYPT_ROUNDS);
    throw new AppError('Invalid credentials', 401, ErrorCode.INVALID_CREDENTIALS);
  }

  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) {
    const retryAfterSeconds = Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000);
    throw new AppError(
      `Account temporarily locked. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
      429,
      ErrorCode.INVALID_CREDENTIALS,
    );
  }

  if (!user.isVerified) {
    throw new AppError(
      'Please verify your account before logging in',
      403,
      ErrorCode.ACCOUNT_NOT_VERIFIED,
    );
  }

  const passwordMatches = await bcrypt.compare(password, user.password ?? '');
  if (!passwordMatches) {
    await recordFailedLogin(user._id, user.failedLoginAttempts, user.lastFailedLoginAt);
    logger.warn({ email }, 'Failed login attempt');
    throw new AppError('Invalid credentials', 401, ErrorCode.INVALID_CREDENTIALS);
  }

  await User.updateOne(
    { _id: user._id },
    {
      $set: { failedLoginAttempts: 0 },
      $unset: { lockedUntil: 1, lastFailedLoginAt: 1 },
    },
  );

  // Checked only after the password, so the account type is never revealed to a guesser.
  assertPortal(user.role, portal);

  const tokens = await createSessionForUser(user, meta);
  logger.info({ userId: user._id, sessionId: tokens.sessionId, portal }, 'User logged in');
  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, role: user.role };
};

export const loginWithGoogle = async (
  credential: string,
  meta: SessionMeta,
  portal: AuthPortal,
) => {
  const clientId = getRequiredEnv('GOOGLE_CLIENT_ID');

  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: clientId });
    payload = ticket.getPayload();
  } catch (error) {
    logger.warn({ error }, 'Google ID token verification failed');
    throw new AppError('Google sign-in could not be verified', 401, ErrorCode.INVALID_CREDENTIALS);
  }

  const googleSub = payload?.sub?.trim();
  const email = payload?.email?.trim().toLowerCase();
  if (!googleSub || !email || payload?.email_verified !== true) {
    throw new AppError('Google account must have a verified email', 401, ErrorCode.INVALID_CREDENTIALS);
  }

  let user = await User.findOne({ googleSub }).select('+googleSub');
  if (user) assertPortal(user.role, portal);

  if (!user) {
    const existingByEmail = await User.findOne({ email }).select('+googleSub');
    if (existingByEmail) {
      // Never link a Google account to an account of another kind through the wrong portal.
      if (existingByEmail.isVerified) assertPortal(existingByEmail.role, portal);
      if (existingByEmail.googleSub && existingByEmail.googleSub !== googleSub) {
        throw new AppError('This email is already linked to another Google account', 409, ErrorCode.USER_EXISTS);
      }

      if (!isGoogleAuthoritativeForEmail(email, payload.hd)) {
        throw new AppError(
          'An account with this email already exists. Sign in with your password first.',
          409,
          ErrorCode.USER_EXISTS,
        );
      }

      // An unfinished (unverified) sign-up becomes an account of this portal.
      if (!existingByEmail.isVerified) {
        const role = PORTALS[portal].registerRole;
        if (!role) throw new AppError('No admin account exists for this Google account', 401, ErrorCode.INVALID_CREDENTIALS);
        existingByEmail.role = role;
      }
      existingByEmail.googleSub = googleSub;
      existingByEmail.isVerified = true;
      existingByEmail.failedLoginAttempts = 0;
      existingByEmail.lockedUntil = undefined;
      existingByEmail.lastFailedLoginAt = undefined;
      await existingByEmail.save();
      user = existingByEmail;
    } else {
      const role = PORTALS[portal].allowGoogleSignUp ? PORTALS[portal].registerRole : null;
      if (!role) {
        throw new AppError('No admin account exists for this Google account', 401, ErrorCode.INVALID_CREDENTIALS);
      }
      user = await User.create({
        email,
        googleSub,
        isVerified: true,
        role,
        failedLoginAttempts: 0,
      });
    }
  }

  await Promise.all([
    OTP.deleteMany({ email: user.email, type: 'REGISTER' }),
    User.updateOne(
      { _id: user._id },
      {
        $set: { failedLoginAttempts: 0, isVerified: true },
        $unset: { lockedUntil: 1, lastFailedLoginAt: 1 },
      },
    ),
  ]);

  const tokens = await createSessionForUser(user, meta);
  logger.info({ userId: user._id, sessionId: tokens.sessionId, portal }, 'User logged in with Google');
  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, role: user.role };
};

/** Refuses an account of another kind, pointing it at the right login. */
function assertPortal(role: string, portal: AuthPortal): void {
  if (roleBelongsToPortal(role, portal)) return;
  const correct = portalOfRole(role);
  throw new AppError(
    `This is a ${PORTALS[correct].label} account. Please sign in through the ${PORTALS[correct].label} login.`,
    403,
    ErrorCode.FORBIDDEN,
  );
}

export const refreshTokenService = async (oldToken: string) => {
  const [sessionId, secret] = splitToken(oldToken);

  if (!sessionId || !secret || !mongoose.isValidObjectId(sessionId)) {
    throw new AppError('Invalid refresh token', 401, ErrorCode.TOKEN_INVALID);
  }

  const session = await Session.findById(sessionId).select('+refreshTokenHash');
  if (!session || session.expiresAt <= new Date()) {
    throw new AppError('Session not found or expired', 401, ErrorCode.SESSION_NOT_FOUND);
  }

  const tokenMatches = await bcrypt.compare(secret, session.refreshTokenHash);
  if (!tokenMatches) {
    // A stale/replayed token means the current session cannot be trusted.
    await Session.deleteOne({ _id: session._id });
    logger.warn({ sessionId, userId: session.userId }, 'Refresh token replay detected');
    throw new AppError('Invalid refresh token', 401, ErrorCode.TOKEN_INVALID);
  }

  const user = await User.findById(session.userId);
  if (!user || !user.isVerified) {
    await Session.deleteOne({ _id: session._id });
    throw new AppError('User not found', 401, ErrorCode.USER_NOT_FOUND);
  }

  const newRefreshSecret = generateSecureToken();
  const newRefreshTokenHash = await bcrypt.hash(newRefreshSecret, BCRYPT_ROUNDS);
  const now = new Date();

  // Compare-and-swap prevents two concurrent requests from rotating the same
  // refresh token successfully.
  const rotationResult = await Session.updateOne(
    {
      _id: session._id,
      refreshTokenHash: session.refreshTokenHash,
      expiresAt: { $gt: now },
    },
    {
      $set: {
        refreshTokenHash: newRefreshTokenHash,
        lastUsedAt: now,
        expiresAt: new Date(now.getTime() + SESSION_EXPIRY_MS),
      },
    },
  );

  if (rotationResult.modifiedCount !== 1) {
    throw new AppError('Refresh token already used', 401, ErrorCode.TOKEN_INVALID);
  }

  const newAccessToken = generateAccessTokenForSession(
    user._id.toString(),
    user.role,
    session._id.toString(),
  );
  const newRefreshToken = buildToken(session._id.toString(), newRefreshSecret);

  logger.info({ userId: user._id, sessionId: session._id }, 'Token refreshed');
  return { newAccessToken, newRefreshToken };
};

export const logoutService = async (refreshToken: string): Promise<void> => {
  const [sessionId, secret] = splitToken(refreshToken);
  if (!sessionId || !secret || !mongoose.isValidObjectId(sessionId)) return;

  const session = await Session.findById(sessionId).select('+refreshTokenHash');
  if (!session) return;

  const tokenMatches = await bcrypt.compare(secret, session.refreshTokenHash);
  if (!tokenMatches) return;

  await Session.deleteOne({ _id: session._id, refreshTokenHash: session.refreshTokenHash });
  logger.info({ sessionId }, 'Session deleted on logout');
};

export const logoutAllService = async (userId: string): Promise<void> => {
  const result = await Session.deleteMany({ userId });
  logger.info({ userId, deleted: result.deletedCount }, 'All sessions terminated');
};

export const forgotPassword = async (email: string) => {
  const safeResponse = {
    message: 'If that email is registered, a reset link has been sent. If it is not in the inbox, check the spam or junk folder.',
  };

  const user = await User.findOne({ email });
  if (!user?.isVerified) return safeResponse;

  const recentlySent = await OTP.exists({
    email,
    type: 'RESET_PASSWORD',
    createdAt: { $gt: new Date(Date.now() - OTP_COOLDOWN_MS) },
  });
  if (recentlySent) return safeResponse;

  const rawToken = crypto.randomBytes(32).toString('hex');
  const hashedToken = await bcrypt.hash(rawToken, BCRYPT_ROUNDS);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_MS);

  await OTP.deleteMany({ email, type: 'RESET_PASSWORD' });
  await OTP.create({
    email,
    otp: hashedToken,
    type: 'RESET_PASSWORD',
    expiresAt,
  });

  const frontendUrl = getRequiredEnv('FRONTEND_URL');
  const resetUrl = new URL('/reset-password', frontendUrl);
  resetUrl.searchParams.set('token', rawToken);
  resetUrl.searchParams.set('email', email);

  await sendEmail({
    to: email,
    senderPurpose: 'auth',
    subject: 'Reset your password',
    template: 'password-reset',
    html: resetPasswordTemplate(resetUrl.toString()),
  });

  logger.info({ email }, 'Password reset link sent');
  return safeResponse;
};

export const resetPassword = async (payload: ResetPasswordPayload) => {
  const { token, email, newPassword } = extractResetCredentials(payload);
  const record = await OTP.findOne({ email, type: 'RESET_PASSWORD' }).select('+otp');

  if (!record) {
    throw new AppError('Invalid or expired reset link', 400, ErrorCode.TOKEN_INVALID);
  }

  if (record.expiresAt <= new Date()) {
    await OTP.deleteOne({ _id: record._id });
    throw new AppError('Reset link expired', 400, ErrorCode.TOKEN_EXPIRED);
  }

  const tokenMatches = await bcrypt.compare(token, record.otp);
  if (!tokenMatches) {
    throw new AppError('Invalid reset token', 400, ErrorCode.TOKEN_INVALID);
  }

  // Consume the reset record before changing the password so two concurrent
  // requests cannot use the same one-time token successfully.
  const consumed = await OTP.deleteOne({ _id: record._id });
  if (consumed.deletedCount !== 1) {
    throw new AppError('Reset token already used', 400, ErrorCode.TOKEN_INVALID);
  }

  const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  const user = await User.findOneAndUpdate(
    { email, isVerified: true },
    {
      $set: { password: hashedPassword, mustChangePassword: false, failedLoginAttempts: 0 },
      $unset: { lockedUntil: 1, lastFailedLoginAt: 1 },
    },
    { new: true },
  );

  if (!user) {
    throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
  }

  await Session.deleteMany({ userId: user._id });

  logger.info({ email }, 'Password reset successful');
  return { message: 'Password reset successful. Please log in again.' };
};

export const changePassword = async (payload: {
  userId: string;
  sessionId: string;
  currentPassword: string;
  newPassword: string;
}) => {
  const { userId, sessionId, currentPassword, newPassword } = payload;
  const user = await User.findById(userId).select('+password');

  if (!user) {
    throw new AppError('User not found', 404, ErrorCode.USER_NOT_FOUND);
  }

  const passwordMatches = await bcrypt.compare(currentPassword, user.password ?? '');
  if (!passwordMatches) {
    throw new AppError('Current password is incorrect', 401, ErrorCode.INVALID_CREDENTIALS);
  }

  const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  await User.updateOne(
    { _id: userId },
    { $set: { password: hashedPassword, mustChangePassword: false } },
  );
  await Session.deleteMany({ userId, _id: { $ne: sessionId } });

  logger.info({ userId }, 'Password changed — other sessions invalidated');
  return { message: 'Password changed successfully.' };
};

export const getActiveSessions = async (userId: string) => {
  const sessions = await Session.find({ userId, expiresAt: { $gt: new Date() } })
    .select('_id userAgent ip lastUsedAt createdAt')
    .sort({ lastUsedAt: -1 });

  return sessions.map((session) => ({
    id: session._id.toString(),
    userAgent: session.userAgent,
    ip: session.ip,
    lastUsedAt: session.lastUsedAt,
    createdAt: session.createdAt,
  }));
};

export const resendOtp = async (email: string, type: OTPType) => {
  if (type === 'RESET_PASSWORD') {
    return forgotPassword(email);
  }

  await assertOtpCooldown(email, type);
  const user = await User.findOne({ email });
  if (!user || user.isVerified) {
    return { message: 'If applicable, a new OTP has been sent. If it is not in the inbox, check the spam or junk folder.' };
  }

  const otp = generateOTP();
  const hashedOtp = await bcrypt.hash(otp, BCRYPT_ROUNDS);
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

  await OTP.deleteMany({ email, type });
  await Promise.all([
    OTP.create({ email, otp: hashedOtp, type, expiresAt }),
    sendEmail({ to: email, senderPurpose: 'auth', subject: 'Verify your account', template: 'account-verification', html: otpTemplate(otp) }),
  ]);

  logger.info({ email, type }, 'OTP resent');
  return { message: 'If applicable, a new OTP has been sent. If it is not in the inbox, check the spam or junk folder.' };
};

async function createSessionForUser(
  user: { _id: mongoose.Types.ObjectId; role: string },
  meta: SessionMeta,
): Promise<{ accessToken: string; refreshToken: string; sessionId: string }> {
  const now = new Date();
  const activeSessions = await Session.find({
    userId: user._id,
    expiresAt: { $gt: now },
  })
    .sort({ lastUsedAt: 1 })
    .select('_id');

  if (activeSessions.length >= MAX_SESSIONS_PER_USER) {
    const sessionsToRemove = activeSessions.slice(
      0,
      activeSessions.length - MAX_SESSIONS_PER_USER + 1,
    );
    await Session.deleteMany({ _id: { $in: sessionsToRemove.map((session) => session._id) } });
  }

  const refreshSecret = generateSecureToken();
  const refreshTokenHash = await bcrypt.hash(refreshSecret, BCRYPT_ROUNDS);
  const session = await Session.create({
    userId: user._id,
    refreshTokenHash,
    ...(meta.userAgent ? { userAgent: meta.userAgent } : {}),
    ...(meta.ip ? { ip: meta.ip } : {}),
    expiresAt: new Date(now.getTime() + SESSION_EXPIRY_MS),
    lastUsedAt: now,
  });

  return {
    accessToken: generateAccessTokenForSession(
      user._id.toString(),
      user.role,
      session._id.toString(),
    ),
    refreshToken: buildToken(session._id.toString(), refreshSecret),
    sessionId: session._id.toString(),
  };
}

function isGoogleAuthoritativeForEmail(email: string, hostedDomain?: string): boolean {
  return email.endsWith('@gmail.com') || Boolean(hostedDomain?.trim());
}

async function assertOtpCooldown(email: string, type: OTPType): Promise<void> {
  const recent = await OTP.exists({
    email,
    type,
    createdAt: { $gt: new Date(Date.now() - OTP_COOLDOWN_MS) },
  });

  if (recent) {
    throw new AppError(
      'Please wait 60 seconds before requesting a new OTP',
      429,
      ErrorCode.OTP_COOLDOWN,
    );
  }
}

async function assertOtpValid(
  otpDoc: { _id: unknown; otp: string; expiresAt: Date; attempts: number },
  providedOtp: string,
): Promise<void> {
  if (otpDoc.expiresAt <= new Date()) {
    await OTP.deleteOne({ _id: otpDoc._id });
    throw new AppError('OTP expired', 400, ErrorCode.OTP_EXPIRED);
  }

  if (otpDoc.attempts >= OTP_MAX_ATTEMPTS) {
    await OTP.deleteOne({ _id: otpDoc._id });
    throw new AppError(
      'Too many failed attempts. Request a new OTP.',
      429,
      ErrorCode.OTP_MAX_ATTEMPTS,
    );
  }

  const otpMatches = await bcrypt.compare(providedOtp, otpDoc.otp);
  if (!otpMatches) {
    const update = await OTP.findOneAndUpdate(
      { _id: otpDoc._id, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true },
    );

    if (update && update.attempts >= OTP_MAX_ATTEMPTS) {
      await OTP.deleteOne({ _id: otpDoc._id });
    }

    throw new AppError('Invalid OTP', 400, ErrorCode.OTP_INVALID);
  }
}

async function recordFailedLogin(
  userId: mongoose.Types.ObjectId,
  currentAttempts: number,
  lastFailedLoginAt?: Date,
): Promise<void> {
  const now = new Date();
  const withinWindow =
    lastFailedLoginAt !== undefined &&
    now.getTime() - lastFailedLoginAt.getTime() <= LOGIN_LOCK_DURATION_MS;
  const attempts = (withinWindow ? currentAttempts : 0) + 1;
  const shouldLock = attempts >= LOGIN_LOCK_ATTEMPTS;

  await User.updateOne(
    { _id: userId },
    {
      $set: {
        failedLoginAttempts: shouldLock ? 0 : attempts,
        lastFailedLoginAt: now,
        ...(shouldLock
          ? { lockedUntil: new Date(now.getTime() + LOGIN_LOCK_DURATION_MS) }
          : {}),
      },
      ...(!shouldLock ? { $unset: { lockedUntil: 1 } } : {}),
    },
  );
}

function extractResetCredentials(payload: ResetPasswordPayload): {
  token: string;
  email: string;
  newPassword: string;
} {
  if ('token' in payload) {
    return {
      token: payload.token,
      email: payload.email.trim().toLowerCase(),
      newPassword: payload.newPassword,
    };
  }

  let url: URL;
  try {
    url = new URL(payload.resetUrl);
  } catch {
    throw new AppError('Invalid reset link', 400, ErrorCode.BAD_REQUEST);
  }

  const token = url.searchParams.get('token')?.trim();
  const email = url.searchParams.get('email')?.trim().toLowerCase();

  if (!token || !email || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new AppError('Invalid reset link', 400, ErrorCode.BAD_REQUEST);
  }

  return { token, email, newPassword: payload.newPassword };
}

function getRequiredEnv(key: string): string {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`Missing required env var: ${key}`);
  return value;
}
