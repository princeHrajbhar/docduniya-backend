import { AppError, ErrorCode } from '../../errors/AppError.js';
import { IpBlock } from './ipBlock.model.js';
import { normalizeIp } from './ipBlock.validation.js';

export class IpBlockService {
  async list() {
    const items = await IpBlock.find().sort({ enabled: -1, createdAt: -1 }).lean();
    return items.map((item) => ({ ...item, id: String(item._id) }));
  }

  async create(input: { address: string; reason: string; enabled: boolean; expiresAt?: Date | null }, actorId: string, actorIp?: string) {
    const address = normalizeIp(input.address);
    if (actorIp && normalizeIp(actorIp) === address) {
      throw new AppError('You cannot block the IP address used for this request', 400, ErrorCode.BAD_REQUEST);
    }
    try {
      const item = await IpBlock.create({
        address,
        reason: input.reason,
        enabled: input.enabled,
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        createdBy: actorId,
      });
      clearIpBlockCache();
      return { ...item.toObject(), id: String(item._id) };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 11000) {
        throw new AppError('This IP address is already in the block list', 409, ErrorCode.DUPLICATE_ENTRY);
      }
      throw error;
    }
  }

  async update(id: string, input: { reason?: string; enabled?: boolean; expiresAt?: Date | null }) {
    const update: Record<string, unknown> = { ...input };
    if (input.expiresAt === null) {
      delete update.expiresAt;
      const item = await IpBlock.findByIdAndUpdate(id, { $set: update, $unset: { expiresAt: 1 } }, { new: true, runValidators: true }).lean();
      if (!item) throw new AppError('IP block not found', 404, ErrorCode.BAD_REQUEST);
      clearIpBlockCache();
      return { ...item, id: String(item._id) };
    }
    const item = await IpBlock.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true }).lean();
    if (!item) throw new AppError('IP block not found', 404, ErrorCode.BAD_REQUEST);
    clearIpBlockCache();
    return { ...item, id: String(item._id) };
  }

  async remove(id: string) {
    const item = await IpBlock.findByIdAndDelete(id);
    if (!item) throw new AppError('IP block not found', 404, ErrorCode.BAD_REQUEST);
    clearIpBlockCache();
  }
}

let cache = new Map<string, boolean>();
let cacheExpiresAt = 0;

export async function isIpBlocked(rawIp: string): Promise<boolean> {
  const address = normalizeIp(rawIp);
  if (!address) return false;
  if (Date.now() >= cacheExpiresAt) {
    const now = new Date();
    const rows = await IpBlock.find({
      enabled: true,
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }],
    }).select('address').lean();
    cache = new Map(rows.map((row) => [normalizeIp(row.address), true]));
    cacheExpiresAt = Date.now() + 30_000;
  }
  return cache.has(address);
}

export function clearIpBlockCache(): void {
  cacheExpiresAt = 0;
  cache.clear();
}
