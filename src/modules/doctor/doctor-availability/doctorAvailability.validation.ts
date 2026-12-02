import { z } from 'zod';
import { DAYS_OF_WEEK } from '../doctor-profile/doctorProfile.model.js';
import {
  DATE_PATTERN,
  LIMITS,
  SCHEDULE_CONSULTATION_MODES,
  SCHEDULE_STATUSES,
  TIME_PATTERN,
} from './doctorAvailability.model.js';

// ---------------------------------------------------------------------------
// Primitive field builders
// ---------------------------------------------------------------------------

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');

/** Optional `_id` on list entries, so clients can send back what GET returned. */
const entryId = { _id: objectId.optional() };

const text = (max: number) => z.string().trim().min(1, 'Cannot be empty').max(max);

const time = z.string().trim().regex(TIME_PATTERN, 'Time must be in 24-hour HH:mm format, e.g. 09:30');

/** A real calendar date, YYYY-MM-DD (2026-02-30 is rejected). */
const localDate = z
  .string()
  .trim()
  .regex(DATE_PATTERN, 'Date must be in YYYY-MM-DD format')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d;
  }, 'Not a real calendar date');

const timezone = z
  .string()
  .trim()
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone (use an IANA name such as Asia/Kolkata)');

const modes = z
  .array(z.enum(SCHEDULE_CONSULTATION_MODES))
  .min(1, 'At least one consultation mode is required')
  .refine((values) => new Set(values).size === values.length, 'Duplicate consultation modes');

const slotDuration = z.number().int().min(5).max(480);
const patientsPerSlot = z.number().int().min(1).max(100);

const before = (a: string, b: string) => a < b; // HH:mm and YYYY-MM-DD both compare as text

// ---------------------------------------------------------------------------
// Shifts, overrides, time off
// ---------------------------------------------------------------------------

const breakSchema = z
  .object({ ...entryId, startTime: time, endTime: time, label: text(100).optional() })
  .strict()
  .refine((b) => before(b.startTime, b.endTime), { path: ['endTime'], message: 'Break must end after it starts' });

const shiftFields = {
  ...entryId,
  startTime: time,
  endTime: time,
  breaks: z.array(breakSchema).max(LIMITS.breaksPerShift).default([]),
  /** Overrides the schedule's slot duration for this shift. */
  slotDurationMinutes: slotDuration.optional(),
  /** Overrides the schedule's patients-per-slot for this shift. */
  maxPatientsPerSlot: patientsPerSlot.optional(),
  /** Overrides the schedule's consultation modes for this shift. */
  consultationModes: modes.optional(),
};

const shiftRule = {
  check: (s: { startTime: string; endTime: string }) => before(s.startTime, s.endTime),
  message: { path: ['endTime'], message: 'Shift must end after it starts (split overnight shifts across two days)' },
};

const shiftSchema = z.object(shiftFields).strict().refine(shiftRule.check, shiftRule.message);

const weeklyShiftSchema = z
  .object({ dayOfWeek: z.enum(DAYS_OF_WEEK), ...shiftFields })
  .strict()
  .refine(shiftRule.check, shiftRule.message);

const dateOverrideSchema = z
  .object({
    ...entryId,
    date: localDate,
    /** false = closed that day; true = open with `shifts` instead of the weekly hours. */
    isAvailable: z.boolean(),
    shifts: z.array(shiftSchema).max(LIMITS.shiftsPerOverride).default([]),
    reason: text(500).optional(),
  })
  .strict()
  .refine((o) => !o.isAvailable || o.shifts.length > 0, { path: ['shifts'], message: 'Add the working hours for this date' })
  .refine((o) => o.isAvailable || o.shifts.length === 0, { path: ['shifts'], message: 'An unavailable date cannot have working hours' });

export const timeOffSchema = z
  .object({ ...entryId, startDate: localDate, endDate: localDate, reason: text(500).optional() })
  .strict()
  .refine((o) => !before(o.endDate, o.startDate), { path: ['endDate'], message: 'Time off cannot end before it starts' });

const bookingWindowSchema = z
  .object({
    /** Patients cannot book a slot starting sooner than this (minutes). */
    minNoticeMinutes: z.number().int().min(0).max(10_080).optional(),
    /** Patients cannot book further ahead than this (days). */
    maxAdvanceDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Schedule field groups
// ---------------------------------------------------------------------------

/** Who and where: fixed once the schedule exists. */
const targetFields = {
  organizationId: objectId,
  /** The doctor's profile id (DoctorProfile._id). */
  doctorId: objectId,
};

const requiredFields = {
  effectiveFrom: localDate,
};

const optionalFields = {
  practiceLocationId: objectId,
  name: text(100),
  notes: text(1000),
  consultationModes: modes,
  timezone,
  effectiveUntil: localDate,
  slotDurationMinutes: slotDuration,
  bufferMinutes: z.number().int().min(0).max(120),
  maxPatientsPerSlot: patientsPerSlot,
  bookingWindow: bookingWindowSchema,
  weeklyShifts: z.array(weeklyShiftSchema).max(LIMITS.weeklyShifts),
  dateOverrides: z
    .array(dateOverrideSchema)
    .max(LIMITS.dateOverrides)
    .refine((list) => new Set(list.map((o) => o.date)).size === list.length, 'Each date can only be overridden once'),
  timeOff: z.array(timeOffSchema).max(LIMITS.timeOff),
  status: z.enum(SCHEDULE_STATUSES),
};

type Shape = Record<string, z.ZodType>;

const allOptional = <T extends Shape>(shape: T) =>
  Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.optional()])) as {
    [K in keyof T]: z.ZodOptional<T[K]>;
  };

/** On update, `null` clears an optional field; lists can also be cleared by sending []. */
const allClearable = <T extends Shape>(shape: T) =>
  Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.nullable().optional()])) as {
    [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>>;
  };

const datesInOrder = (value: { effectiveFrom?: string | null; effectiveUntil?: string | null }) =>
  !value.effectiveFrom || !value.effectiveUntil || !before(value.effectiveUntil, value.effectiveFrom);
const datesRule = { path: ['effectiveUntil'], message: 'Schedule cannot end before it starts' };

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/** POST /schedules */
export const createScheduleSchema = z
  .object({ ...targetFields, ...requiredFields, ...allOptional(optionalFields) })
  .strict()
  .refine(datesInOrder, datesRule)
  .refine((value) => (value.weeklyShifts?.length ?? 0) > 0 || Boolean(value.dateOverrides?.some((o) => o.isAvailable)), {
    path: ['weeklyShifts'],
    message: 'Add at least one weekly shift or one available date',
  });

/** PATCH /schedules/:id: only the fields sent change. Doctor and organization cannot change. */
export const updateScheduleSchema = z
  .object({ ...allOptional(requiredFields), ...allClearable(optionalFields) })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required')
  .refine(datesInOrder, datesRule);

export const scheduleIdParamSchema = z.object({ id: objectId });

export const timeOffParamSchema = z.object({ id: objectId, itemId: objectId });

export const scheduleListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    organizationId: objectId.optional(),
    doctorId: objectId.optional(),
    status: z.enum(SCHEDULE_STATUSES).optional(),
  })
  .strict();

export const slotsParamSchema = z.object({ doctorId: objectId });

/** GET /doctors/:doctorId/slots */
export const slotsQuerySchema = z
  .object({
    /** First local date (default: today). */
    from: localDate.optional(),
    /** Last local date, inclusive (default: 6 days after `from`; at most 31 days). */
    to: localDate.optional(),
    organizationId: objectId.optional(),
    mode: z.enum(SCHEDULE_CONSULTATION_MODES).optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || !before(q.to, q.from), { path: ['to'], message: '`to` cannot be before `from`' });

export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;
export type TimeOffInput = z.infer<typeof timeOffSchema>;
export type ScheduleListQuery = z.infer<typeof scheduleListSchema>;
export type SlotsQuery = z.infer<typeof slotsQuerySchema>;
