import mongoose, { Schema } from 'mongoose';
import type { Document } from 'mongoose';

interface Timestamps {
  createdAt: Date;
  updatedAt: Date;
}

// ─── Session ─────────────────────────────────────────────────────────────────

export interface ISession extends Document, Timestamps {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  /** bcrypt hash of the refresh-token secret; plaintext is never stored. */
  refreshTokenHash: string;
  userAgent?: string;
  ip?: string;
  expiresAt: Date;
  lastUsedAt: Date;
}

const sessionSchema = new Schema<ISession>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    refreshTokenHash: { type: String, required: true, select: false },
    userAgent: String,
    ip: String,
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
sessionSchema.index({ userId: 1, lastUsedAt: -1 });

export const Session = mongoose.model<ISession>('Session', sessionSchema);

// ─── User ─────────────────────────────────────────────────────────────────────

export type UserRole = string;

/** Built-in account roles. Custom roles can still be created via /api/roles. */
export const USER_ROLES = {
  PATIENT: 'patient',
  DOCTOR: 'doctor',
  ADMIN: 'admin',
  SUPER_ADMIN: 'super-admin',
} as const;

/** Every new account (email registration, Google sign-in, admin-created) starts as a patient. */
export const DEFAULT_USER_ROLE = USER_ROLES.PATIENT;

export interface IUser extends Document, Timestamps {
  _id: mongoose.Types.ObjectId;
  email: string;
  password?: string;
  /** Stable Google account identifier (OIDC `sub`), never the email address. */
  googleSub?: string;
  isVerified: boolean;
  isActive: boolean;
  role: UserRole;
  mustChangePassword: boolean;
  failedLoginAttempts: number;
  lockedUntil?: Date;
  lastFailedLoginAt?: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, select: false },
    googleSub: { type: String, unique: true, sparse: true, trim: true, select: false },
    isVerified: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    role: { type: String, default: DEFAULT_USER_ROLE, lowercase: true, trim: true, maxlength: 80, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
    mustChangePassword: { type: Boolean, default: false },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: Date,
    lastFailedLoginAt: Date,
  },
  { timestamps: true },
);

export const User = mongoose.model<IUser>('User', userSchema);

// ─── OTP / password-reset token ───────────────────────────────────────────────

export type OTPType = 'REGISTER' | 'RESET_PASSWORD';

export interface IOTP extends Document, Timestamps {
  email: string;
  /** bcrypt hash of the OTP or password-reset token. */
  otp: string;
  type: OTPType;
  expiresAt: Date;
  attempts: number;
}

const otpSchema = new Schema<IOTP>(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    otp: { type: String, required: true, select: false },
    type: { type: String, enum: ['REGISTER', 'RESET_PASSWORD'], required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
  },
  { timestamps: true },
);

otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpSchema.index({ email: 1, type: 1, createdAt: -1 });

export const OTP = mongoose.model<IOTP>('OTP', otpSchema);
