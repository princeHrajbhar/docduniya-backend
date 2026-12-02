import { S3StorageProvider } from './providers/s3.provider.js';
import { loadFileStorageConfig } from './storage.config.js';
import { StorageError } from './storage.errors.js';
import { presentAssetUrls } from './asset.presenter.js';
import { StorageProviderRegistry } from './storage.registry.js';
import { FileStorageService } from './storage.service.js';
import type {
  GetAssetUrlOptions,
  StoredAsset,
  UploadAssetInput,
  UploadAssetsInput,
} from './storage.types.js';

const config = loadFileStorageConfig();
const registry = new StorageProviderRegistry();

registry.register(new S3StorageProvider(config.s3));

if (!registry.has(config.defaultProvider)) {
  throw new StorageError(
    `Default storage provider "${config.defaultProvider}" is not configured. Configured providers: ${registry.names().join(', ') || 'none'}`,
    'STORAGE_PROVIDER_NOT_CONFIGURED',
  );
}

export const fileStorage = new FileStorageService(registry, {
  defaultProvider: config.defaultProvider,
  defaultVisibility: config.defaultVisibility,
  uploadConcurrency: config.uploadConcurrency,
});

export const getConfiguredStorageProviders = () => registry.names();

export const uploadAsset = (input: UploadAssetInput): Promise<StoredAsset> =>
  fileStorage.upload(input);
export const uploadAssets = (input: UploadAssetsInput): Promise<StoredAsset[]> =>
  fileStorage.uploadMany(input);
export const deleteAsset = (asset?: StoredAsset | null): Promise<void> =>
  fileStorage.delete(asset);
export const deleteAssets = (assets: Array<StoredAsset | null | undefined>): Promise<void> =>
  fileStorage.deleteMany(assets);
export const getAssetUrl = (asset?: StoredAsset | null, options?: GetAssetUrlOptions): Promise<string> =>
  fileStorage.getUrl(asset, options);
export const presentAssets = <T>(payload: T, options?: GetAssetUrlOptions): Promise<T> =>
  presentAssetUrls(payload, fileStorage, options);
