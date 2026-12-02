/**
 * Typed configuration for the asset library, storage and pages modules.
 * Values come from the same environment variables as the rest of the API.
 */
const optional = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const positive = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const stripSlash = (value: string | undefined): string | undefined =>
  value?.replace(/\/+$/, '');

const bucket = optional(process.env.AWS_S3_BUCKET) ?? optional(process.env.AWS_BUCKET_NAME);
const region = optional(process.env.AWS_REGION);

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? 'development',

  /** Only S3 is registered for the asset library. */
  STORAGE_PROVIDER: 's3' as const,

  AWS_REGION: region,
  AWS_S3_BUCKET: bucket,

  /** Public CDN / bucket base URL, no trailing slash. */
  AWS_CDN_URL: stripSlash(
    optional(process.env.AWS_CDN_URL) ??
      optional(process.env.ASSET_BASE_URL) ??
      (bucket && region ? `https://${bucket}.s3.${region}.amazonaws.com` : undefined),
  ),

  /** Public website origin, used for canonical URLs and the sitemap. */
  SITE_URL: stripSlash(optional(process.env.SITE_URL) ?? optional(process.env.FRONTEND_URL)),

  MAX_FILE_SIZE_MB: Math.min(positive(process.env.MAX_FILE_SIZE_MB, 50), 500),
  MAX_FILES_PER_REQUEST: Math.floor(positive(process.env.MAX_FILES_PER_REQUEST, 10)),
};
