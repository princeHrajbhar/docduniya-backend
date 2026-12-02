import mongoose, { Schema, type Document, type Model } from 'mongoose';
import { ALL_PERMISSIONS, type Permission } from './permission.constants.js';

export interface IAccessRole extends Document {
  name: string;
  slug: string;
  description?: string;
  permissions: Permission[];
  isSystem: boolean;
  isAssignable: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const AccessRoleSchema = new Schema<IAccessRole>({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  slug: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    maxlength: 80,
    match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  },
  description: { type: String, trim: true, maxlength: 500 },
  permissions: [{ type: String, enum: ALL_PERMISSIONS }],
  isSystem: { type: Boolean, default: false, index: true },
  isAssignable: { type: Boolean, default: true },
}, { timestamps: true, optimisticConcurrency: true });

AccessRoleSchema.index({ name: 1 });

export const AccessRole: Model<IAccessRole> =
  mongoose.models.AccessRole || mongoose.model<IAccessRole>('AccessRole', AccessRoleSchema);
