import nodemailer, { type Transporter } from 'nodemailer';
import type {
  EmailMessage,
  EmailProvider,
  EmailSendResult,
  SmtpEmailProviderConfig,
} from '../email.types.js';

export class SmtpEmailProvider implements EmailProvider {
  readonly name;
  private readonly transporter: Transporter<any, any>;

  constructor(config: SmtpEmailProviderConfig) {
    this.name = config.provider;

    const auth =
      config.username && config.password
        ? { user: config.username, pass: config.password }
        : undefined;

    const transportOptions = {
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(auth ? { auth } : {}),
      ...(config.pool
        ? {
            pool: true,
            maxConnections: config.maxConnections,
            maxMessages: config.maxMessages,
          }
        : {}),
    };

    // Nodemailer accepts SMTP pooling options at runtime, but its public
    // TypeScript overloads do not consistently expose `pool` across versions.
    // Keep the compatibility cast isolated to this library boundary.
    this.transporter = nodemailer.createTransport(transportOptions as any);
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const info = await this.transporter.sendMail(message);
    return { messageId: info.messageId };
  }

  async verify(): Promise<void> {
    await this.transporter.verify();
  }

  close(): void {
    this.transporter.close();
  }
}
