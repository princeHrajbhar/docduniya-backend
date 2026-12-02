export type StorageErrorCode =
  | 'STORAGE_PROVIDER_NOT_FOUND'
  | 'STORAGE_PROVIDER_NOT_CONFIGURED'
  | 'INVALID_UPLOAD_FILE'
  | 'INVALID_STORAGE_KEY'
  | 'IMAGE_OPTIMIZATION_FAILED'
  | 'UPLOAD_FAILED'
  | 'DELETE_FAILED'
  | 'DOWNLOAD_FAILED'
  | 'SIGNED_URL_UNSUPPORTED'
  | 'MIGRATION_FAILED'
  | 'LEGACY_ASSET_NOT_MIGRATABLE';

export class StorageError extends Error {
  constructor(
    message: string,
    public readonly code: StorageErrorCode,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'StorageError';
  }
}
