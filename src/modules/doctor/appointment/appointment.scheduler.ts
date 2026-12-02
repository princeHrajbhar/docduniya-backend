import { logger } from '../../../config/Logger.js';
import { expireLapsedHolds } from './appointment.service.js';
import { sendDueReminders } from './appointment.reminders.js';

/**
 * Appointment background work, every APPOINTMENT_HOLD_SWEEP_SECONDS:
 *  1. release slot holds nobody confirmed (booking already treats them as free; this tidies
 *     the records and patients' lists);
 *  2. send due reminders and notices, when APPOINTMENT_REMINDERS_ENABLED=true.
 *
 * Both steps are safe on several instances: holds expire idempotently and reminders are
 * claimed atomically, so nothing is sent twice.
 *
 * APPOINTMENT_HOLD_SWEEP_SECONDS: seconds between runs (default 60; 0 disables everything).
 * APPOINTMENT_REMINDERS_ENABLED:  "true" to send reminders (default off, so a development
 *                                 server never emails real patients by accident).
 */

const DEFAULT_INTERVAL_SECONDS = 60;

let timer: NodeJS.Timeout | undefined;
let running = false;

function intervalSeconds(): number {
  const raw = process.env.APPOINTMENT_HOLD_SWEEP_SECONDS?.trim();
  if (raw === undefined || raw === '') return DEFAULT_INTERVAL_SECONDS;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_INTERVAL_SECONDS;
}

export function remindersEnabled(): boolean {
  return process.env.APPOINTMENT_REMINDERS_ENABLED?.trim().toLowerCase() === 'true';
}

async function run(): Promise<void> {
  if (running) return; // never overlap with a slow previous run
  running = true;
  try {
    const expired = await expireLapsedHolds();
    if (expired) logger.info({ expired }, 'Lapsed appointment holds released');
  } catch (error) {
    logger.error({ error }, 'Appointment hold sweep failed');
  }
  try {
    if (remindersEnabled()) await sendDueReminders();
  } catch (error) {
    logger.error({ error }, 'Appointment reminder run failed');
  } finally {
    running = false;
  }
}

export function startAppointmentHoldSweeper(): void {
  const seconds = intervalSeconds();
  if (seconds === 0 || timer) return;
  timer = setInterval(() => void run(), seconds * 1000);
  timer.unref();
  logger.info({ intervalSeconds: seconds, remindersEnabled: remindersEnabled() }, 'Appointment background jobs scheduled');
}

export function stopAppointmentHoldSweeper(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
