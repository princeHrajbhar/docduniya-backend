import { isIP } from 'node:net';
import { z } from 'zod';

const ipAddress = z.string().trim().max(128).refine((value) => isIP(normalizeIp(value)) !== 0, 'Enter a valid IPv4 or IPv6 address');

export const createIpBlockSchema = z.object({
  address: ipAddress,
  reason: z.string().trim().min(3).max(500),
  enabled: z.boolean().optional().default(true),
  expiresAt: z.coerce.date().optional().nullable(),
}).strict();

export const updateIpBlockSchema = z.object({
  reason: z.string().trim().min(3).max(500).optional(),
  enabled: z.boolean().optional(),
  expiresAt: z.coerce.date().optional().nullable(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required');

export const ipBlockIdSchema = z.object({ id: z.string().regex(/^[0-9a-fA-F]{24}$/) });

export function normalizeIp(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith('::ffff:')) return trimmed.slice(7);
  return trimmed === '::1' ? '127.0.0.1' : trimmed;
}
