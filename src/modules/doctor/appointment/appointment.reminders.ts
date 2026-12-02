import crypto from 'node:crypto';
import { logger } from '../../../config/Logger.js';
import { sendEmail } from '../../../email/email.service.js';
import { emailLayout, escapeEmailHtml, stripEmailHtml } from '../../../email/utils/emailTemplate.js';
import { User } from '../../auth/auth.model.js';
import { Appointment, LIMITS, type IAppointment, type Reminder, REMINDER_CHANNELS, REMINDER_TYPES } from './appointment.model.js';

/**
 * Sends appointment reminders and notices.
 *
 * Reminders are stored on the appointment (`reminders[]`) when something happens (booking,
 * reschedule, cancellation, doctor unavailable, follow-up). A worker sends the ones that
 * are due:
 *  - claim:   one atomic update moves the due reminders of one appointment to `sending`
 *             with a claim id, so two server instances never send the same reminder;
 *  - recover: a claim older than CLAIM_LEASE_MS (worker crashed) is taken over;
 *  - check:   a reminder that no longer makes sense is skipped (e.g. "your visit is in 1 hour"
 *             for a cancelled appointment, or after the visit started);
 *  - retry:   a failed send is retried with back-off, then marked `failed`.
 */

type ReminderType = (typeof REMINDER_TYPES)[number];
type ReminderChannel = (typeof REMINDER_CHANNELS)[number];

const CLAIM_LEASE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 5 * 60_000;
const DEFAULT_BATCH = 50;
const DEFAULT_CHANNEL: ReminderChannel = 'email';

// ===========================================================================
// Creating reminders
// ===========================================================================

/** A reminder entry ready to be stored on an appointment. */
export function reminderEntry(type: ReminderType, scheduledFor: Date, channel: ReminderChannel = DEFAULT_CHANNEL) {
  return { type, channel, scheduledFor, status: 'scheduled' as const, attempts: 0 };
}

/** Confirmation (or reschedule notice) now, plus 24 h and 1 h before the visit when still ahead. */
export function visitReminders(start: Date, now: Date, first: 'booking_confirmation' | 'reschedule_notice' = 'booking_confirmation') {
  const reminders = [reminderEntry(first, now)];
  for (const [type, hours] of [['reminder_24h', 24], ['reminder_1h', 1]] as const) {
    const at = new Date(start.getTime() - hours * 3_600_000);
    if (at > now) reminders.push(reminderEntry(type, at));
  }
  return reminders;
}

/** `$push` operator that appends reminders and keeps the list bounded. */
export function pushReminders(...entries: Array<ReturnType<typeof reminderEntry>>) {
  return { reminders: { $each: entries, $slice: -LIMITS.reminders } };
}

// ===========================================================================
// Channels (email today; sms / whatsapp / push plug in here)
// ===========================================================================

export interface ReminderMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  type: ReminderType;
  appointmentId: string;
}

export type ReminderChannelSender = (message: ReminderMessage) => Promise<{ messageId?: string }>;

const channels: Partial<Record<ReminderChannel, ReminderChannelSender>> = {
  email: async (message) => {
    const result = await sendEmail({
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      template: `appointment-${message.type}`,
      senderPurpose: 'team',
    });
    return { messageId: result.messageId };
  },
};

/** Registers (or removes) a channel sender, e.g. an SMS gateway, or a fake one in tests. */
export function setReminderChannel(channel: ReminderChannel, sender: ReminderChannelSender | undefined): void {
  if (sender) channels[channel] = sender;
  else delete channels[channel];
}

// ===========================================================================
// Sending
// ===========================================================================

export interface ReminderRunResult {
  sent: number;
  skipped: number;
  retried: number;
  failed: number;
}

/** Sends every due reminder (up to `batch` appointments per run). */
export async function sendDueReminders(now = new Date(), batch = DEFAULT_BATCH): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { sent: 0, skipped: 0, retried: 0, failed: 0 };
  for (let i = 0; i < batch; i += 1) {
    const claimId = crypto.randomUUID();
    const appointment = await claimNext(now, claimId);
    if (!appointment) break;
    const claimed = appointment.reminders.filter((r) => r.status === 'sending' && r.claimId === claimId);
    for (const reminder of claimed) {
      const outcome = await deliver(appointment, reminder, now);
      await settle(appointment, reminder, claimId, outcome, now);
      result[outcome.kind] += 1;
    }
  }
  if (result.sent || result.failed || result.retried) logger.info(result, 'Appointment reminders processed');
  return result;
}

/** Atomically claims the due (or abandoned) reminders of one appointment. */
async function claimNext(now: Date, claimId: string): Promise<IAppointment | null> {
  const staleClaim = new Date(now.getTime() - CLAIM_LEASE_MS);
  const due = { status: 'scheduled', scheduledFor: { $lte: now } };
  const abandoned = { status: 'sending', claimedAt: { $lte: staleClaim } };
  return Appointment.findOneAndUpdate(
    { reminders: { $elemMatch: { $or: [due, abandoned] } } },
    { $set: { 'reminders.$[r].status': 'sending', 'reminders.$[r].claimedAt': now, 'reminders.$[r].claimId': claimId } },
    {
      new: true,
      arrayFilters: [{ $or: [
        { 'r.status': 'scheduled', 'r.scheduledFor': { $lte: now } },
        { 'r.status': 'sending', 'r.claimedAt': { $lte: staleClaim } },
      ] }],
    },
  );
}

type Outcome =
  | { kind: 'sent'; messageId?: string }
  | { kind: 'skipped'; reason: string }
  | { kind: 'retried'; error: string }
  | { kind: 'failed'; error: string };

/** Statuses an appointment must be in for each kind of message to still make sense. */
const VALID_WHEN: Record<ReminderType, readonly string[]> = {
  booking_confirmation: ['confirmed'],
  reschedule_notice: ['confirmed'],
  reminder_24h: ['confirmed'],
  reminder_1h: ['confirmed', 'checked_in'],
  availability_notice: ['confirmed'],
  cancellation_notice: ['cancelled'],
  follow_up_due: ['completed'],
  review_request: ['completed'],
};

async function deliver(appointment: IAppointment, reminder: Reminder, now: Date): Promise<Outcome> {
  if (!VALID_WHEN[reminder.type].includes(appointment.status)) {
    return { kind: 'skipped', reason: `Appointment is ${appointment.status}` };
  }
  if ((reminder.type === 'reminder_24h' || reminder.type === 'reminder_1h') && appointment.scheduledStart <= now) {
    return { kind: 'skipped', reason: 'The visit already started' };
  }
  if (reminder.type === 'availability_notice' && !appointment.availabilityIssue) {
    return { kind: 'skipped', reason: 'The doctor is available again' };
  }
  const send = channels[reminder.channel];
  if (!send) return { kind: 'skipped', reason: `No ${reminder.channel} sender is configured` };

  const to = await recipientOf(appointment, reminder.channel);
  if (!to) return { kind: 'skipped', reason: `The patient has no ${reminder.channel} address` };

  try {
    const { messageId } = await send({ to, ...messageFor(appointment, reminder.type), type: reminder.type, appointmentId: String(appointment._id) });
    return { kind: 'sent', messageId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return (reminder.attempts ?? 0) + 1 >= MAX_ATTEMPTS ? { kind: 'failed', error: message } : { kind: 'retried', error: message };
  }
}

/** Writes the outcome, only if this worker still owns the claim. */
async function settle(appointment: IAppointment, reminder: Reminder, claimId: string, outcome: Outcome, now: Date): Promise<void> {
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = { 'reminders.$[r].claimId': 1, 'reminders.$[r].claimedAt': 1 };
  if (outcome.kind === 'sent') {
    set['reminders.$[r].status'] = 'sent';
    set['reminders.$[r].sentAt'] = now;
    if (outcome.messageId) set['reminders.$[r].messageId'] = outcome.messageId.slice(0, 300);
    unset['reminders.$[r].error'] = 1;
  } else if (outcome.kind === 'skipped') {
    set['reminders.$[r].status'] = 'skipped';
    set['reminders.$[r].error'] = outcome.reason.slice(0, 500);
  } else {
    set['reminders.$[r].status'] = outcome.kind === 'failed' ? 'failed' : 'scheduled';
    set['reminders.$[r].error'] = outcome.error.slice(0, 500);
    set['reminders.$[r].attempts'] = (reminder.attempts ?? 0) + 1;
    if (outcome.kind === 'retried') {
      set['reminders.$[r].scheduledFor'] = new Date(now.getTime() + RETRY_BACKOFF_MS * ((reminder.attempts ?? 0) + 1));
    }
  }
  await Appointment.updateOne(
    { _id: appointment._id },
    { $set: set, $unset: unset },
    { arrayFilters: [{ 'r._id': reminder._id, 'r.claimId': claimId }] },
  );
  if (outcome.kind === 'failed') {
    logger.error({ appointmentId: appointment._id, type: reminder.type, error: outcome.error }, 'Appointment reminder failed');
  }
}

async function recipientOf(appointment: IAppointment, channel: ReminderChannel): Promise<string | undefined> {
  if (channel === 'email') {
    if (appointment.patientSnapshot?.email) return appointment.patientSnapshot.email;
    const user = await User.findById(appointment.patientUserId).select('email').lean();
    return user?.email;
  }
  // sms / whatsapp: the phone number captured at booking
  return appointment.patientSnapshot?.phone;
}

// ===========================================================================
// Message content
// ===========================================================================

function whenText(appointment: IAppointment): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: appointment.timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(appointment.scheduledStart);
}

function whereText(appointment: IAppointment): string {
  if (appointment.consultationMode !== 'in_person') return `Online (${appointment.consultationMode})`;
  const place = appointment.locationSnapshot;
  const address = place?.address ? [place.address.line1, place.address.city].filter(Boolean).join(', ') : '';
  return [place?.name, address].filter(Boolean).join(' - ') || 'The clinic';
}

const SUBJECTS: Record<ReminderType, string> = {
  booking_confirmation: 'Your appointment is confirmed',
  reschedule_notice: 'Your appointment was rescheduled',
  reminder_24h: 'Reminder: your appointment is tomorrow',
  reminder_1h: 'Reminder: your appointment is in 1 hour',
  cancellation_notice: 'Your appointment was cancelled',
  availability_notice: 'Action needed: your doctor is unavailable',
  follow_up_due: 'Time for your follow-up visit',
  review_request: 'How was your visit?',
};

const INTROS: Record<ReminderType, string> = {
  booking_confirmation: 'Your appointment is booked.',
  reschedule_notice: 'Your appointment has a new time.',
  reminder_24h: 'This is a reminder of your appointment tomorrow.',
  reminder_1h: 'Your appointment starts in about an hour.',
  cancellation_notice: 'Your appointment has been cancelled.',
  availability_notice: 'The doctor can no longer see you at the booked time. Please reschedule or cancel this appointment.',
  follow_up_due: 'Your doctor recommended a follow-up visit. You can book it now.',
  review_request: 'Thank you for your visit. Please rate your doctor and share your experience.',
};

function messageFor(appointment: IAppointment, type: ReminderType) {
  const rows: Array<[string, string]> = [
    ['Doctor', appointment.doctorSnapshot?.displayName ?? 'Your doctor'],
    ['When', whenText(appointment)],
    ['Where', whereText(appointment)],
    ['Booking reference', appointment.appointmentNumber],
  ];
  if (appointment.tokenNumber && type !== 'cancellation_notice') rows.push(['Queue token', String(appointment.tokenNumber)]);
  if (type === 'cancellation_notice' && appointment.cancellation?.reason) rows.push(['Reason', appointment.cancellation.reason]);
  if (type === 'availability_notice' && appointment.availabilityIssue) rows.push(['Reason', appointment.availabilityIssue.reason]);
  if (type === 'follow_up_due' && appointment.followUp?.notes) rows.push(['Doctor\'s note', appointment.followUp.notes]);
  if (appointment.patientInstructions && ['booking_confirmation', 'reminder_24h', 'reminder_1h'].includes(type)) {
    rows.push(['Instructions', appointment.patientInstructions]);
  }
  if (appointment.teleconsultation?.joinUrl && ['reminder_1h', 'booking_confirmation'].includes(type)) {
    rows.push(['Join link', appointment.teleconsultation.joinUrl]);
  }

  const table = rows
    .map(([label, value]) => `<tr><td style="padding:4px 12px 4px 0;color:#64748b">${escapeEmailHtml(label)}</td><td style="padding:4px 0"><strong>${escapeEmailHtml(value)}</strong></td></tr>`)
    .join('');
  const html = emailLayout({
    eyebrow: 'Appointment',
    title: SUBJECTS[type],
    body: `<p>Hello ${escapeEmailHtml(appointment.patientSnapshot?.fullName ?? '')},</p><p>${escapeEmailHtml(INTROS[type])}</p><table role="presentation">${table}</table>`,
    actionLabel: 'View appointment',
    actionUrl: `${(process.env.FRONTEND_URL || 'http://localhost:3000').trim().replace(/\/$/, '')}/appointments/${String(appointment._id)}`,
  });
  return { subject: SUBJECTS[type], html, text: stripEmailHtml(html) };
}
