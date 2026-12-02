import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { storedAssetSchema, type StoredAsset } from '../file-manager/index.js';

export interface IManagedFile extends Document {
  ownerId: Types.ObjectId;
  createdBy: Types.ObjectId;
  category: string;
  label?: string;
  asset: StoredAsset;
  metadata: Record<string, string>;
  createdAt: Date;
  updatedAt: Date;
}

const ManagedFileSchema = new Schema<IManagedFile>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    category: { type: String, required: true, trim: true, lowercase: true, maxlength: 80, index: true },
    label: { type: String, trim: true, maxlength: 200 },
    asset: { type: storedAssetSchema, required: true },
    metadata: { type: Map, of: String, default: {} },
  },
  { timestamps: true, optimisticConcurrency: true },
);

ManagedFileSchema.index({ ownerId: 1, createdAt: -1 });
ManagedFileSchema.index({ 'asset.provider': 1, createdAt: -1 });
ManagedFileSchema.index({ 'asset.storageKey': 1 }, { unique: true });

export const ManagedFile: Model<IManagedFile> =
  mongoose.models.ManagedFile || mongoose.model<IManagedFile>('ManagedFile', ManagedFileSchema);
