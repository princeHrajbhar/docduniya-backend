export type { Actor } from '../doctor-profile/doctorProfile.types.js';

/** Longest date range one slot request may cover. */
export const MAX_SLOT_RANGE_DAYS = 31;

/** Default slot range when `to` is not given. */
export const DEFAULT_SLOT_RANGE_DAYS = 7;

/** Value a field returns to when the client clears it with `null` on update. */
export const CLEARED_VALUES: Record<string, () => unknown> = {
  name: () => 'Regular schedule',
  consultationModes: () => ['in_person'],
  bookingWindow: () => ({}),
  bufferMinutes: () => 0,
};
