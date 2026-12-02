import { logger } from '../../../config/Logger.js';
import { expireLapsedMemberships } from './organizationMembership.service.js';

/**
 * Expires join requests / invitations nobody answered (they are also expired lazily
 * whenever they are read). Idempotent: safe on several instances.
 *
 * MEMBERSHIP_EXPIRY_SWEEP_MINUTES: minutes between runs (default 60; 0 disables).
 */

const DEFAULT_INTERVAL_MINUTES = 60;

let timer: NodeJS.Timeout | undefined;

function intervalMinutes(): number {
  const raw = process.env.MEMBERSHIP_EXPIRY_SWEEP_MINUTES?.trim();
  if (raw === undefined || raw === '') return DEFAULT_INTERVAL_MINUTES;
  const minutes = Number(raw);
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_INTERVAL_MINUTES;
}

async function sweep(): Promise<void> {
  try {
    const expired = await expireLapsedMemberships();
    if (expired) logger.info({ expired }, 'Unanswered membership requests expired');
  } catch (error) {
    logger.error({ error }, 'Membership expiry sweep failed');
  }
}

export function startMembershipExpirySweeper(): void {
  const minutes = intervalMinutes();
  if (minutes === 0 || timer) return;
  timer = setInterval(() => void sweep(), minutes * 60_000);
  timer.unref();
}

export function stopMembershipExpirySweeper(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
