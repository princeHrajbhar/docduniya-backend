export type EmailProviderName =
  | 'gmail'
  | 'titan'
  | 'godaddy'
  | 'microsoft'
  | 'zoho'
  | 'smtp';

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

export interface EmailSendResult {
  messageId: string;
}

export interface EmailProvider {
  readonly name: EmailProviderName;
  send(message: EmailMessage): Promise<EmailSendResult>;
  verify(): Promise<void>;
  close(): void;
}

export interface SmtpEmailProviderConfig {
  provider: EmailProviderName;
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  password?: string;
  pool: boolean;
  maxConnections: number;
  maxMessages: number;
}
