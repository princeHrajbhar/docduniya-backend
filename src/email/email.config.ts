import type { EmailProviderName, SmtpEmailProviderConfig } from './email.types.js';

export type EmailSenderPurpose = 'hr' | 'lead' | 'campaign' | 'auth' | 'project' | 'team';

interface ProviderPreset {
  host: string;
  port: number;
  secure: boolean;
}

const PROVIDER_PRESETS: Record<Exclude<EmailProviderName, 'smtp'>, ProviderPreset> = {
  gmail: {
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
  },
  titan: {
    host: 'smtp.titan.email',
    port: 465,
    secure: true,
  },
  godaddy: {
    host: 'smtpout.secureserver.net',
    port: 465,
    secure: true,
  },
  microsoft: {
    host: 'smtp.office365.com',
    port: 587,
    secure: false,
  },
  zoho: {
    host: 'smtp.zoho.com',
    port: 465,
    secure: true,
  },
};

function optional(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function boolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return value.trim().toLowerCase() === 'true';
}

function normalizeProvider(value: string | undefined, env: NodeJS.ProcessEnv): EmailProviderName {
  const requested = optional(value)?.toLowerCase();
  if (!requested) {
    // Backward compatibility: an existing SMTP_HOST configuration remains generic SMTP.
    if (optional(env.EMAIL_SMTP_HOST) || optional(env.SMTP_HOST)) return 'smtp';
    throw new Error(
      'EMAIL_PROVIDER is required. Supported values: titan, gmail, microsoft, zoho, godaddy, smtp',
    );
  }

  if (requested === 'google') return 'gmail';
  if (requested === 'go-daddy') return 'godaddy';
  if (requested === 'godaddy-titan' || requested === 'titan-email') return 'titan';
  if (
    requested === 'office365'
    || requested === 'microsoft365'
    || requested === 'm365'
    || requested === 'outlook'
  ) return 'microsoft';
  if (requested === 'zoho-mail') return 'zoho';
  if (
    requested === 'gmail'
    || requested === 'titan'
    || requested === 'godaddy'
    || requested === 'microsoft'
    || requested === 'zoho'
    || requested === 'smtp'
  ) {
    return requested;
  }

  throw new Error(
    `Unsupported EMAIL_PROVIDER "${requested}". Supported values: titan, gmail, microsoft, zoho, godaddy, smtp`,
  );
}

export function loadEmailProviderConfig(env: NodeJS.ProcessEnv = process.env): SmtpEmailProviderConfig {
  const provider = normalizeProvider(env.EMAIL_PROVIDER, env);
  const preset = provider === 'smtp' ? undefined : PROVIDER_PRESETS[provider];

  // Named providers deliberately use their own complete connection profiles.
  // That prevents stale Gmail/SMTP host values from following the application
  // when EMAIL_PROVIDER is changed. Select `smtp` for a custom server.
  const host = preset?.host || optional(env.EMAIL_SMTP_HOST) || optional(env.SMTP_HOST);
  if (!host) {
    throw new Error('EMAIL_SMTP_HOST is required when EMAIL_PROVIDER=smtp');
  }

  const username = optional(env.EMAIL_USERNAME) || optional(env.SMTP_USER) || optional(env.EMAIL_USER);
  const password = optional(env.EMAIL_PASSWORD) || optional(env.SMTP_PASS) || optional(env.EMAIL_PASS);
  if (Boolean(username) !== Boolean(password)) {
    throw new Error('Email username and password must either both be set or both be empty');
  }

  const port = preset?.port
    ?? positiveInteger(env.EMAIL_SMTP_PORT || env.SMTP_PORT, 587);
  const secure = preset?.secure
    ?? boolean(env.EMAIL_SMTP_SECURE || env.SMTP_SECURE, false);

  return {
    provider,
    host,
    port,
    secure,
    username,
    password,
    pool: boolean(env.EMAIL_SMTP_POOL, true),
    maxConnections: positiveInteger(env.EMAIL_SMTP_MAX_CONNECTIONS || env.SMTP_MAX_CONNECTIONS, 5),
    maxMessages: positiveInteger(env.EMAIL_SMTP_MAX_MESSAGES || env.SMTP_MAX_MESSAGES, 100),
  };
}

export function getEmailFrom(
  env: NodeJS.ProcessEnv = process.env,
  overrideAddress?: string,
  purpose: EmailSenderPurpose = 'team',
): string {
  const address = getEmailAddress(env, overrideAddress, purpose);
  if (!address) {
    throw new Error('EMAIL_FROM or EMAIL_USERNAME is required');
  }

  // Transactional and campaign mail must present the company brand, never a staff mailbox name.
  const name = optional(env.EMAIL_COMPANY_NAME)
    || optional(env.EMAIL_FROM_NAME)
    || optional(env.COMPANY_NAME)
    || 'QuantumFinix';
  return `"${name.replace(/["\r\n]/g, '')}" <${address}>`;
}

export function getEmailAddress(
  env: NodeJS.ProcessEnv = process.env,
  overrideAddress?: string,
  purpose: EmailSenderPurpose = 'team',
): string | undefined {
  return optional(overrideAddress)
    || getPurposeAddress(purpose, env)
    || optional(env.EMAIL_FROM)
    || optional(env.EMAIL_USERNAME)
    || optional(env.SMTP_USER)
    || optional(env.EMAIL_USER);
}

export function getPurposeAddress(
  purpose: EmailSenderPurpose,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const purposeVariables: Record<EmailSenderPurpose, string | undefined> = {
    hr: env.EMAIL_HR_FROM,
    lead: env.EMAIL_LEAD_FROM,
    campaign: env.EMAIL_CAMPAIGN_FROM,
    auth: env.EMAIL_AUTH_FROM,
    project: env.EMAIL_PROJECT_FROM,
    team: env.EMAIL_TEAM_FROM,
  };
  return optional(purposeVariables[purpose]);
}
