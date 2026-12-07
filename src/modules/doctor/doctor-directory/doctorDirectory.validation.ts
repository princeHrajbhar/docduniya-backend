import { z } from 'zod';
import { CONSULTATION_MODES } from '../doctor-profile/doctorProfile.model.js';

export const directoryQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(12),
    /** Matches doctor name or specialization. */
    search: z.string().trim().max(100).optional(),
    specialization: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    mode: z.enum(CONSULTATION_MODES).optional(),
  })
  .strict();

export const directoryDoctorParamSchema = z.object({
  doctorId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId'),
});

export type DirectoryQuery = z.infer<typeof directoryQuerySchema>;
