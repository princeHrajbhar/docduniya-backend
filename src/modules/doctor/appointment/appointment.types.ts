export type { Actor } from '../doctor-profile/doctorProfile.types.js';

/**
 * Booking rules. Each one closes a known failure mode:
 *  - HOLD_MINUTES: a slot is reserved only while the patient checks out, then released.
 *  - MAX_ACTIVE_HOLDS / MAX_UPCOMING: stop one account hoarding slots.
 *  - LATE_CANCELLATION_HOURS: late cancellations are recorded (no-show tracking).
 *  - MAX_RESCHEDULES: stop endless slot juggling.
 *  - NO_SHOW_GRACE_MINUTES / CHECK_IN_EARLY_MINUTES: status changes only around the visit time.
 */
export const BOOKING_RULES = {
  HOLD_MINUTES: 10,
  MAX_ACTIVE_HOLDS: 3,
  MAX_UPCOMING: 10,
  LATE_CANCELLATION_HOURS: 2,
  MAX_RESCHEDULES: 3,
  NO_SHOW_GRACE_MINUTES: 15,
  CHECK_IN_EARLY_MINUTES: 120,
  /** Alternatives offered when the requested slot is gone. */
  SUGGESTIONS: 5,
  SUGGESTION_DAYS: 7,
  /** Doctor search: how far ahead "next available" looks. */
  SEARCH_DAYS: 7,
} as const;

/** Which side of the appointment the caller is acting as (decides access and what they may do). */
export type Perspective = 'patient' | 'doctor' | 'organization' | 'admin';

export const ONLINE_MODES = ['video', 'audio', 'chat'] as const;

/**
 * Status changes and who may make them.
 * `from`: statuses the change is allowed from.
 */
export const TRANSITIONS = {
  'check-in': { to: 'checked_in', from: ['confirmed'], by: ['doctor', 'organization', 'admin'] },
  start: { to: 'in_progress', from: ['confirmed', 'checked_in'], by: ['doctor', 'admin'] },
  complete: { to: 'completed', from: ['in_progress'], by: ['doctor', 'admin'] },
  'no-show': { to: 'no_show', from: ['confirmed'], by: ['doctor', 'organization', 'admin'] },
} as const;

export type TransitionName = keyof typeof TRANSITIONS;

/** Cancellation categories each side may use. */
export const CANCEL_CATEGORIES_BY_ROLE: Record<Perspective, readonly string[]> = {
  patient: ['patient_request', 'rescheduled_elsewhere', 'other'],
  doctor: ['doctor_unavailable', 'emergency', 'other'],
  organization: ['clinic_closed', 'doctor_unavailable', 'emergency', 'duplicate_booking', 'other'],
  admin: ['patient_request', 'doctor_unavailable', 'clinic_closed', 'emergency', 'duplicate_booking', 'no_confirmation', 'rescheduled_elsewhere', 'other'],
};

export const DEFAULT_CANCEL_CATEGORY: Record<Perspective, string> = {
  patient: 'patient_request',
  doctor: 'doctor_unavailable',
  organization: 'clinic_closed',
  admin: 'other',
};
