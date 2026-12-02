import type { StoredAsset, StorageProviderName } from './storage.types.js';

const ABSOLUTE_URL = /^https?:\/\//i;

export interface LegacyAssetOptions {
  defaultProvider?: StorageProviderName;
  s3Bucket?: string;
  s3Region?: string;
}

/**
 * Transitional helper for old schemas that store a URL/key string.
 * Use it while migrating records to StoredAsset. It intentionally does not
 * pretend to know file size or MIME type.
 */
export const normalizeLegacyAsset = (
  value: string,
  options: LegacyAssetOptions = {},
): Partial<StoredAsset> & Pick<StoredAsset, 'provider' | 'storageKey' | 'visibility'> => {
  const trimmed = value.trim();
  let storageKey = trimmed.replace(/^\/+/, '');
  let provider = options.defaultProvider || 's3';
  let url: string | undefined;

  if (ABSOLUTE_URL.test(trimmed)) {
    url = trimmed;
    const parsed = new URL(trimmed);

    if (parsed.hostname.includes('amazonaws.com')) {
      provider = 's3';
      storageKey = parsed.pathname.replace(/^\/+/, '');
      if (options.s3Bucket && storageKey.startsWith(`${options.s3Bucket}/`)) {
        storageKey = storageKey.slice(options.s3Bucket.length + 1);
      }
    }
  }

  return {
    provider,
    storageKey: decodeURIComponent(storageKey),
    visibility: 'public',
    ...(url ? { url } : {}),
  };
};
