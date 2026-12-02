import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');

export const fileIdSchema = z.object({ id: objectId }).strict();

export const uploadManagedFileSchema = z
  .object({
    ownerId: objectId.optional(),
    visibility: z.enum(['public', 'private']).optional(),
    category: z.string().trim().min(1).max(80).default('general'),
    label: z.string().trim().max(200).optional(),
    folder: z.string().trim().min(1).max(300).optional(),
    filename: z.string().trim().min(1).max(200).optional(),
    optimizeImage: z.enum(['true', 'false']).optional(),
    caption: z.string().trim().max(500).optional(),
    altText: z.string().trim().max(300).optional(),
    description: z.string().trim().max(1000).optional(),
    title: z.string().trim().max(200).optional(),
    metadata: z.preprocess((value) => {
      if (typeof value !== 'string') return value;
      try { return JSON.parse(value); } catch { return value; }
    }, z.record(z.string(), z.string().max(500)).optional()),
  })
  .strict();

export const managedFileListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    ownerId: objectId.optional(),
    category: z.string().trim().max(80).optional(),
    search: z.string().trim().max(200).optional(),
  })
  .strict();

export const updateManagedFileSeoSchema = z.object({
  label: z.string().trim().max(200).optional(),
  title: z.string().trim().max(200).optional(),
  description: z.string().trim().max(1000).optional(),
  altText: z.string().trim().max(300).optional(),
  caption: z.string().trim().max(500).optional(),
}).strict();
