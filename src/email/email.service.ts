import { logger } from '../config/Logger.js';
import { AppError, ErrorCode } from '../errors/AppError.js';
import { getEmailFrom, type EmailSenderPurpose } from './email.config.js';
import { getEmailProvider } from './email.factory.js';

export interface DirectEmailData {
  to: string;
  fromEmail?: string;
  senderPurpose?: EmailSenderPurpose;
  subject: string;
  html: string;
  replyTo?: string;
  text?: string;
  template?: string;
  campaignId?: string;
}

export interface DirectEmailResult {
  messageId: string;
  to: string;
}

function normalizeEmail(data: DirectEmailData): DirectEmailData {
  const to = data.to.trim().toLowerCase();
  const fromEmail = data.fromEmail?.trim().toLowerCase();
  const subject = data.subject.trim();
  const html = data.html.trim();
  if (!to || !subject || !html) {
    throw new Error('Email requires to, subject, and html');
  }
  return { ...data, to, ...(fromEmail ? { fromEmail } : {}), subject, html };
}

export async function sendEmail(data: DirectEmailData): Promise<DirectEmailResult> {
  const normalized = normalizeEmail(data);

  const sender = getEmailFrom(
    process.env,
    normalized.fromEmail,
    normalized.senderPurpose ?? 'team',
  );
  let info;
  try {
    info = await getEmailProvider().send({
      from: sender,
      to: normalized.to,
      subject: normalized.subject,
      html: normalized.html,
      ...(normalized.text ? { text: normalized.text } : {}),
      ...(normalized.replyTo ? { replyTo: normalized.replyTo } : {}),
      headers: {
        ...(normalized.template ? { 'X-QuantumFinix-Template': normalized.template } : {}),
        ...(normalized.campaignId ? { 'X-QuantumFinix-Campaign-Id': normalized.campaignId } : {}),
      },
    });
  } catch (error) {
    // The mail server's reason stays in the log; callers get a message safe to show.
    logger.error({ err: error, template: normalized.template }, 'Email delivery failed');
    throw new AppError(
      "We couldn't send the email right now. Please try again later.",
      503,
      ErrorCode.EMAIL_DELIVERY_FAILED,
    );
  }

  logger.info(
    { to: normalized.to, template: normalized.template, campaignId: normalized.campaignId, messageId: info.messageId },
    'Email sent directly',
  );
  return { messageId: info.messageId, to: normalized.to };
}

export async function sendEmails(
  messages: DirectEmailData[],
): Promise<{ sent: number; failed: number }> {
  if (!messages.length) return { sent: 0, failed: 0 };

  const allowed = messages.map(normalizeEmail);
  const concurrency = Math.max(1, Math.min(20, Number(process.env.EMAIL_SEND_CONCURRENCY || 5)));
  let cursor = 0;
  let sent = 0;
  let failed = 0;

  async function worker(): Promise<void> {
    while (cursor < allowed.length) {
      const index = cursor++;
      const message = allowed[index];
      try {
        await sendEmail(message);
        sent += 1;
      } catch (error) {
        failed += 1;
        logger.error(
          { error, to: message.to, template: message.template, campaignId: message.campaignId },
          'Direct email send failed',
        );
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, allowed.length) }, () => worker()));
  return { sent, failed };
}
