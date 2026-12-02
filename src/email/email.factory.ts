import { logger } from '../config/Logger.js';
import { loadEmailProviderConfig } from './email.config.js';
import type { EmailProvider } from './email.types.js';
import { SmtpEmailProvider } from './providers/smtp.provider.js';

let providerInstance: EmailProvider | undefined;

export function getEmailProvider(): EmailProvider {
  if (providerInstance) return providerInstance;

  const config = loadEmailProviderConfig();

  // Named providers are SMTP presets. `smtp` supports any other compatible
  // service through explicit environment variables.
  providerInstance = new SmtpEmailProvider(config);
  logger.info(
    {
      emailProvider: providerInstance.name,
      smtpHost: config.host,
      smtpPort: config.port,
      smtpSecure: config.secure,
    },
    'Email provider initialized',
  );
  return providerInstance;
}

export async function verifyEmailProvider(): Promise<void> {
  const provider = getEmailProvider();
  await provider.verify();
  logger.info({ emailProvider: provider.name }, 'Email provider connection verified');
}

export function closeEmailProvider(): void {
  providerInstance?.close();
  providerInstance = undefined;
}
