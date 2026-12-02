import type { FilterQuery } from 'mongoose';
import { AppError, ErrorCode } from '../../errors/AppError.js';
import {
  deleteAsset,
  getAssetUrl,
  uploadAsset,
  type AssetVisibility,
} from '../file-manager/index.js';
import { User } from '../auth/auth.model.js';
import { ManagedFile, type IManagedFile } from './managedFile.model.js';
import type { z } from 'zod';
import type { managedFileListSchema, updateManagedFileSeoSchema, uploadManagedFileSchema } from './managedFile.validation.js';

type UploadBody = z.infer<typeof uploadManagedFileSchema>;
type ListQuery = z.infer<typeof managedFileListSchema>;
type SeoBody = z.infer<typeof updateManagedFileSeoSchema>;

export class ManagedFileService {
  async upload(file: Express.Multer.File, body: UploadBody, actorUserId: string, isAdmin: boolean) {
    const ownerId = isAdmin && body.ownerId ? body.ownerId : actorUserId;
    if (!(await User.exists({ _id: ownerId }))) {
      throw new AppError('File owner not found', 404, ErrorCode.USER_NOT_FOUND);
    }

    const seoMetadata = {
      ...(body.metadata || {}),
      ...(body.title ? { title: body.title } : {}),
      ...(body.description ? { description: body.description } : {}),
      ...(body.altText ? { altText: body.altText } : {}),
      ...(body.caption ? { caption: body.caption } : {}),
    };

    const asset = await uploadAsset({
      file,
      folder: body.folder || `managed/${ownerId}/${body.category}`,
      visibility: body.visibility as AssetVisibility | undefined,
      filename: body.filename || body.title || body.altText || body.label || file.originalname,
      imageOptimization: body.optimizeImage === 'false' ? false : undefined,
      metadata: seoMetadata,
    });

    try {
      return await ManagedFile.create({
        ownerId,
        createdBy: actorUserId,
        category: body.category,
        label: body.label,
        asset,
        metadata: seoMetadata,
      });
    } catch (error) {
      await deleteAsset(asset).catch(() => undefined);
      throw error;
    }
  }

  async list(query: ListQuery, actorUserId: string, isAdmin: boolean) {
    const filter: FilterQuery<IManagedFile> = isAdmin ? {} : { ownerId: actorUserId };
    if (isAdmin && query.ownerId) filter.ownerId = query.ownerId;
    if (query.category) filter.category = query.category.toLowerCase();
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      filter.$or = [{ label: search }, { 'asset.originalName': search }, { 'asset.storageKey': search }];
    }
    const skip = (query.page - 1) * query.limit;
    const [files, total] = await Promise.all([
      ManagedFile.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(query.limit)
        .populate('ownerId', 'email role')
        .populate('createdBy', 'email role')
        .exec(),
      ManagedFile.countDocuments(filter),
    ]);
    return { files, total };
  }

  async get(id: string, actorUserId: string, isAdmin: boolean) {
    const file = await ManagedFile.findById(id)
      .populate('ownerId', 'email role')
      .populate('createdBy', 'email role')
      .exec();
    if (!file) throw new AppError('File not found', 404, ErrorCode.BAD_REQUEST);
    const ownerId = String((file.ownerId as unknown as { _id?: unknown })._id || file.ownerId);
    if (!isAdmin && ownerId !== actorUserId) {
      throw new AppError('Insufficient permissions', 403, ErrorCode.FORBIDDEN);
    }
    return file;
  }

  async remove(id: string, actorUserId: string, isAdmin: boolean): Promise<void> {
    const file = await this.get(id, actorUserId, isAdmin);
    await deleteAsset(file.asset);
    await ManagedFile.deleteOne({ _id: file._id });
  }

  async updateSeo(id: string, body: SeoBody, actorUserId: string) {
    const file = await this.get(id, actorUserId, true);
    if (body.label !== undefined) file.label = body.label;
    if (body.title !== undefined) file.asset.title = body.title;
    if (body.description !== undefined) file.asset.description = body.description;
    if (body.altText !== undefined) file.asset.altText = body.altText;
    if (body.caption !== undefined) file.asset.caption = body.caption;
    file.metadata = {
      ...Object.fromEntries(file.metadata instanceof Map ? file.metadata.entries() : Object.entries(file.metadata || {})),
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.altText !== undefined ? { altText: body.altText } : {}),
      ...(body.caption !== undefined ? { caption: body.caption } : {}),
    };
    await file.save();
    return file;
  }

  async present(file: IManagedFile) {
    const plain = file.toObject();
    return {
      ...plain,
      id: String(file._id),
      asset: {
        ...plain.asset,
        url: await getAssetUrl(plain.asset, {
          expiresInSeconds: 900,
          filename: plain.asset.originalName,
        }),
      },
    };
  }

}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
