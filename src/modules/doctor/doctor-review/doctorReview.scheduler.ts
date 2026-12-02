import { logger } from '../../../config/Logger.js';
import { recalculateDoctorRatings } from './doctorReview.rating.js';

/**
 * Periodic full recount of every doctor's rating (the repair path).
 *
 * Ratings are normally kept current by atomic per-review deltas; this job only
 * corrects rare drift (e.g. the process stopping between saving a review and applying
 * its delta). It is idempotent, so running it on several instances is harmless, but
 * on a multi-instance deployment it is cheaper to enable it on one instance only.
 *
 * RATING_RECONCILE_INTERVAL_HOURS: hours between runs (default 24; 0 disables).
 */

const DEFAULT_INTERVAL_HOURS = 24;

let timer: NodeJS.Timeout | undefined;
let running = false;

function intervalHours(): number {
  const raw = process.env.RATING_RECONCILE_INTERVAL_HOURS?.trim();
  if (raw === undefined || raw === '') return DEFAULT_INTERVAL_HOURS;
  const hours = Number(raw);
  return Number.isFinite(hours) && hours >= 0 ? hours : DEFAULT_INTERVAL_HOURS;
}

async function reconcile(): Promise<void> {
  if (running) return; // never overlap with a slow previous run
  running = true;
  const startedAt = Date.now();
  try {
    await recalculateDoctorRatings();
    logger.info({ durationMs: Date.now() - startedAt }, 'Doctor rating reconciliation finished');
  } catch (error) {
    logger.error({ error }, 'Doctor rating reconciliation failed');
  } finally {
    running = false;
  }
}

export function startRatingReconciliation(): void {
  const hours = intervalHours();
  if (hours === 0 || timer) return;
  timer = setInterval(() => void reconcile(), hours * 60 * 60 * 1000);
  timer.unref(); // never keeps the process alive on shutdown
  logger.info({ intervalHours: hours }, 'Doctor rating reconciliation scheduled');
}

export function stopRatingReconciliation(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
