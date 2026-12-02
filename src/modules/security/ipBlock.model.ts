import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

export interface IIpBlock extends Document {
  address: string;
  reason: string;
  enabled: boolean;
  expiresAt?: Date;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const IpBlockSchema = new Schema<IIpBlock>({
  address: { type: String, required: true, unique: true, trim: true, lowercase: true, index: true, maxlength: 128 },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  enabled: { type: Boolean, default: true, index: true },
  expiresAt: { type: Date, index: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

IpBlockSchema.index({ enabled: 1, expiresAt: 1 });

export const IpBlock: Model<IIpBlock> = mongoose.models.IpBlock || mongoose.model<IIpBlock>('IpBlock', IpBlockSchema);
