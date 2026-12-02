import 'dotenv/config';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { logger } from '../config/Logger.js';
import { ensureSystemRoles } from '../modules/access-control/role.service.js';
import { OTP, Session, User } from '../modules/auth/auth.model.js';

const BCRYPT_ROUNDS = 12;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function validatePassword(password: string): void {
  const valid =
    password.length >= 8 &&
    password.length <= 128 &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password) &&
    /[0-9]/.test(password) &&
    /[^A-Za-z0-9]/.test(password);

  if (!valid) {
    throw new Error(
      'ADMIN_PASSWORD must be 8-128 characters and include uppercase, lowercase, number, and special character',
    );
  }
}

async function main(): Promise<void> {
  const email = required('ADMIN_EMAIL').toLowerCase();
  const password = required('ADMIN_PASSWORD');
  const configuredRole =
    process.env.ADMIN_ROLE?.trim().toLowerCase() || 'super-admin';

  if (configuredRole !== 'super-admin') {
    throw new Error('ADMIN_ROLE must be super-admin');
  }

  validatePassword(password);
  await connectDB();
  await ensureSystemRoles();

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const admin = await User.findOneAndUpdate(
    { email },
    {
      $set: {
        email,
        password: passwordHash,
        role: 'super-admin',
        isVerified: true,
        mustChangePassword: false,
        failedLoginAttempts: 0,
      },
      $unset: { lockedUntil: 1, lastFailedLoginAt: 1 },
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true,
      runValidators: true,
    },
  );

  await Promise.all([
    Session.deleteMany({ userId: admin._id }),
    OTP.deleteMany({ email }),
  ]);

  logger.info(
    { userId: admin._id, email, role: 'super-admin' },
    'Super Admin account created or updated',
  );
}

main()
  .catch((error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.fatal({ err }, 'Super Admin bootstrap failed');
    console.error(`Super Admin bootstrap failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.connection.close().catch(() => undefined);
  });
