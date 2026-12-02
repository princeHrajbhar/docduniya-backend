import { env } from "../../config/env.js";

import { STORAGE_ERROR_CODES, STORAGE_PROVIDERS } from "./storage.constants.js";
import { StorageError } from "./storage.error.js";
import { S3StorageProvider } from "./providers/s3.provider.js";
import type { StorageProvider } from "./providers/storage-provider.interface.js";
import type { StorageProviderName } from "./storage.types.js";

/**
 * The only place that knows which concrete providers exist and how they
 * are configured. The rest of the codebase asks for a provider by name
 * (or for the active one) and sees only the StorageProvider interface.
 */
const factories: Record<StorageProviderName, () => StorageProvider> = {
  s3: () =>
    new S3StorageProvider({
      region: requireConfig(env.AWS_REGION, "AWS_REGION"),
      bucket: requireConfig(env.AWS_S3_BUCKET, "AWS_S3_BUCKET"),
      publicUrl: requireConfig(env.AWS_CDN_URL, "AWS_CDN_URL"),
    }),
};

// Providers are built lazily, so only the ones actually used need their
// configuration, and old assets keep resolving their original provider.
const instances = new Map<StorageProviderName, StorageProvider>();

function requireConfig(value: string | undefined, name: string): string {
  if (!value) {
    throw new StorageError(
      `Missing configuration: ${name}`,
      STORAGE_ERROR_CODES.PROVIDER_CONFIG,
      500
    );
  }

  return value;
}

function isProviderName(value: string): value is StorageProviderName {
  return (STORAGE_PROVIDERS as readonly string[]).includes(value);
}

export function getStorageProvider(name?: string): StorageProvider {
  const providerName = name ?? env.STORAGE_PROVIDER;

  if (!isProviderName(providerName)) {
    throw new StorageError(
      `Unknown storage provider: ${providerName}`,
      STORAGE_ERROR_CODES.UNKNOWN_PROVIDER,
      500
    );
  }

  let provider = instances.get(providerName);

  if (!provider) {
    provider = factories[providerName]();
    instances.set(providerName, provider);
  }

  return provider;
}

export function getActiveStorageProvider(): StorageProvider {
  return getStorageProvider(env.STORAGE_PROVIDER);
}
