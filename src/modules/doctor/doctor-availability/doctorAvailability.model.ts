import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { DAYS_OF_WEEK } from '../doctor-profile/doctorProfile.model.js';

/**
 * A doctor's working schedule at one organization: when they are there, their shifts and
 * breaks, how long each appointment slot is and how many patients fit in a slot.
 * Bookable time slots for patients are generated from this (see doctorAvailability.slots.ts).
 *
 * Times are local wall-clock times ("09:30") in the schedule's `timezone`; dates are local
 * calendar dates ("2026-12-25"). A shift cannot cross midnight: split it across two days.
 */

// ---------------------------------------------------------------------------
// Allowed values
// ---------------------------------------------------------------------------

/** Modes a scheduled slot can be booked for (home visits are arranged separately). */
export const SCHEDULE_CONSULTATION_MODES = ['in_person', 'video', 'audio', 'chat'] as const;

/** active: generates bookable slots; paused: kept but hidden from booking. */
export const SCHEDULE_STATUSES = ['active', 'paused'] as const;

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export const LIMITS = {
  weeklyShifts: 50,
  breaksPerShift: 10,
  dateOverrides: 120,
  shiftsPerOverride: 10,
  timeOff: 100,
} as const;

export const DEFAULTS = {
  timezone: 'Asia/Kolkata',
  slotDurationMinutes: 15,
  bufferMinutes: 0,
  maxPatientsPerSlot: 1,
  minNoticeMinutes: 60,
  maxAdvanceDays: 30,
} as const;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface ShiftBreak {
  _id?: Types.ObjectId;
  startTime: string;
  endTime: string;
  /** e.g. "Lunch", "Ward round". */
  label?: string;
}

/** A continuous working period. Per-shift values override the schedule defaults. */
export interface Shift {
  _id?: Types.ObjectId;
  startTime: string;
  endTime: string;
  breaks: ShiftBreak[];
  slotDurationMinutes?: number;
  maxPatientsPerSlot?: number;
  consultationModes?: Array<Values<typeof SCHEDULE_CONSULTATION_MODES>>;
}

export interface WeeklyShift extends Shift {
  dayOfWeek: Values<typeof DAYS_OF_WEEK>;
}

/** One specific date: closed (`isAvailable: false`) or open with these hours instead of the weekly ones. */
export interface DateOverride {
  _id?: Types.ObjectId;
  date: string;
  isAvailable: boolean;
  shifts: Shift[];
  reason?: string;
}

/** Leave / holiday / conference: no slots on any date in the range (inclusive). */
export interface TimeOff {
  _id?: Types.ObjectId;
  startDate: string;
  endDate: string;
  reason?: string;
}

export interface BookingWindow {
  /** Patients cannot book a slot starting sooner than this. */
  minNoticeMinutes: number;
  /** Patients cannot book further ahead than this. */
  maxAdvanceDays: number;
}

export interface IDoctorAvailability extends Document {
  doctorId: Types.ObjectId;
  doctorUserId: Types.ObjectId;
  organizationId: Types.ObjectId;
  /** The doctor's practice-location entry for this organization, if they have one. */
  practiceLocationId?: Types.ObjectId;

  name: string;
  notes?: string;
  consultationModes: Array<Values<typeof SCHEDULE_CONSULTATION_MODES>>;
  timezone: string;

  // Validity
  effectiveFrom: string;
  effectiveUntil?: string;

  // Slot rules (defaults for every shift)
  slotDurationMinutes: number;
  /** Gap left after each slot (cleaning, notes). */
  bufferMinutes: number;
  maxPatientsPerSlot: number;
  bookingWindow: BookingWindow;

  // When
  weeklyShifts: WeeklyShift[];
  dateOverrides: DateOverride[];
  timeOff: TimeOff[];

  status: Values<typeof SCHEDULE_STATUSES>;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const str = (maxlength: number, required = false) => ({
  type: String,
  trim: true,
  maxlength,
  ...(required ? { required: true } : {}),
});

const time = {
  type: String,
  required: true,
  match: [TIME_PATTERN, 'Time must be in 24-hour HH:mm format'] as [RegExp, string],
};
const date = (required = true) => ({
  type: String,
  required,
  match: [DATE_PATTERN, 'Date must be in YYYY-MM-DD format'] as [RegExp, string],
});

const bounded = (max: number) => ({
  validator: (value: unknown[]) => !Array.isArray(value) || value.length <= max,
  message: `At most ${max} entries are allowed`,
});
const listOf = <T>(item: T, max: number) => ({ type: [item], default: [], validate: bounded(max) });

const modes = { type: [{ type: String, enum: SCHEDULE_CONSULTATION_MODES as unknown as string[] }], default: undefined };

const breakSchema = new Schema<ShiftBreak>({ startTime: time, endTime: time, label: str(100) }, { _id: true });

const shiftFields = {
  startTime: time,
  endTime: time,
  breaks: listOf(breakSchema, LIMITS.breaksPerShift),
  slotDurationMinutes: { type: Number, min: 5, max: 480 },
  maxPatientsPerSlot: { type: Number, min: 1, max: 100 },
  consultationModes: modes,
};

const shiftSchema = new Schema<Shift>(shiftFields, { _id: true });

const weeklyShiftSchema = new Schema<WeeklyShift>(
  { dayOfWeek: { type: String, enum: DAYS_OF_WEEK as unknown as string[], required: true }, ...shiftFields },
  { _id: true },
);

const dateOverrideSchema = new Schema<DateOverride>(
  {
    date: date(),
    isAvailable: { type: Boolean, required: true },
    shifts: listOf(shiftSchema, LIMITS.shiftsPerOverride),
    reason: str(500),
  },
  { _id: true },
);

const timeOffSchema = new Schema<TimeOff>({ startDate: date(), endDate: date(), reason: str(500) }, { _id: true });

const bookingWindowSchema = new Schema<BookingWindow>(
  {
    minNoticeMinutes: { type: Number, min: 0, max: 10_080, default: DEFAULTS.minNoticeMinutes },
    maxAdvanceDays: { type: Number, min: 1, max: 365, default: DEFAULTS.maxAdvanceDays },
  },
  { _id: false },
);

const DoctorAvailabilitySchema = new Schema<IDoctorAvailability>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'DoctorProfile', required: true },
    doctorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    practiceLocationId: { type: Schema.Types.ObjectId },

    name: { ...str(100), default: 'Regular schedule' },
    notes: str(1000),
    consultationModes: {
      type: [{ type: String, enum: SCHEDULE_CONSULTATION_MODES as unknown as string[] }],
      default: ['in_person'],
      validate: { validator: (value: unknown[]) => value.length > 0, message: 'At least one consultation mode is required' },
    },
    timezone: { ...str(50), default: DEFAULTS.timezone },

    effectiveFrom: date(),
    effectiveUntil: date(false),

    slotDurationMinutes: { type: Number, min: 5, max: 480, default: DEFAULTS.slotDurationMinutes },
    bufferMinutes: { type: Number, min: 0, max: 120, default: DEFAULTS.bufferMinutes },
    maxPatientsPerSlot: { type: Number, min: 1, max: 100, default: DEFAULTS.maxPatientsPerSlot },
    bookingWindow: { type: bookingWindowSchema, default: () => ({}) },

    weeklyShifts: listOf(weeklyShiftSchema, LIMITS.weeklyShifts),
    dateOverrides: listOf(dateOverrideSchema, LIMITS.dateOverrides),
    timeOff: listOf(timeOffSchema, LIMITS.timeOff),

    status: { type: String, enum: SCHEDULE_STATUSES as unknown as string[], default: 'active' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export const toMinutes = (value: string): number => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

const validTime = (value?: string): value is string => typeof value === 'string' && TIME_PATTERN.test(value);

type Invalidate = (path: string, message: string) => void;

/** Shift times, breaks inside the shift and not overlapping, and room for at least one slot. */
function checkShift(shift: Shift, path: string, defaultDuration: number, invalidate: Invalidate): void {
  if (!validTime(shift.startTime) || !validTime(shift.endTime)) return;
  const start = toMinutes(shift.startTime);
  const end = toMinutes(shift.endTime);
  if (end <= start) {
    invalidate(`${path}.endTime`, 'Shift must end after it starts (split overnight shifts across two days)');
    return;
  }
  if ((shift.slotDurationMinutes ?? defaultDuration) > end - start) {
    invalidate(`${path}.slotDurationMinutes`, 'Slot duration is longer than the shift');
  }

  const breaks = (shift.breaks ?? [])
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => validTime(b.startTime) && validTime(b.endTime))
    .sort((x, y) => toMinutes(x.b.startTime) - toMinutes(y.b.startTime));
  let previousEnd = -1;
  for (const { b, i } of breaks) {
    const breakStart = toMinutes(b.startTime);
    const breakEnd = toMinutes(b.endTime);
    if (breakEnd <= breakStart) invalidate(`${path}.breaks.${i}.endTime`, 'Break must end after it starts');
    else if (breakStart < start || breakEnd > end) invalidate(`${path}.breaks.${i}`, 'Break must be inside the shift');
    else if (breakStart < previousEnd) invalidate(`${path}.breaks.${i}`, 'Breaks cannot overlap');
    previousEnd = Math.max(previousEnd, breakEnd);
  }
}

/** Shifts on the same day must not overlap. */
function checkNoOverlap(shifts: Shift[], pathOf: (i: number) => string, invalidate: Invalidate): void {
  const ranges = shifts
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => validTime(s.startTime) && validTime(s.endTime) && s.startTime < s.endTime)
    .sort((x, y) => toMinutes(x.s.startTime) - toMinutes(y.s.startTime));
  for (let k = 1; k < ranges.length; k += 1) {
    if (toMinutes(ranges[k].s.startTime) < toMinutes(ranges[k - 1].s.endTime)) {
      invalidate(pathOf(ranges[k].i), 'Shifts on the same day cannot overlap');
    }
  }
}

DoctorAvailabilitySchema.pre('validate', function () {
  const invalidate: Invalidate = (path, message) => this.invalidate(path, message);
  const duration = this.slotDurationMinutes ?? DEFAULTS.slotDurationMinutes;

  if (this.effectiveUntil && this.effectiveFrom && this.effectiveUntil < this.effectiveFrom) {
    invalidate('effectiveUntil', 'Schedule cannot end before it starts');
  }

  this.weeklyShifts.forEach((shift, i) => checkShift(shift, `weeklyShifts.${i}`, duration, invalidate));
  for (const day of DAYS_OF_WEEK) {
    const indexes = this.weeklyShifts.map((s, i) => (s.dayOfWeek === day ? i : -1)).filter((i) => i >= 0);
    checkNoOverlap(indexes.map((i) => this.weeklyShifts[i]), (k) => `weeklyShifts.${indexes[k]}`, invalidate);
  }

  const dates = new Set<string>();
  this.dateOverrides.forEach((override, i) => {
    if (dates.has(override.date)) invalidate(`dateOverrides.${i}.date`, `Date ${override.date} is listed twice`);
    dates.add(override.date);
    if (override.isAvailable && override.shifts.length === 0) {
      invalidate(`dateOverrides.${i}.shifts`, 'Add the working hours for this date, or mark it unavailable');
    }
    if (!override.isAvailable && override.shifts.length > 0) {
      invalidate(`dateOverrides.${i}.shifts`, 'An unavailable date cannot have working hours');
    }
    override.shifts.forEach((shift, j) => checkShift(shift, `dateOverrides.${i}.shifts.${j}`, duration, invalidate));
    checkNoOverlap(override.shifts, (j) => `dateOverrides.${i}.shifts.${j}`, invalidate);
  });

  this.timeOff.forEach((off, i) => {
    if (off.startDate && off.endDate && off.endDate < off.startDate) {
      invalidate(`timeOff.${i}.endDate`, 'Time off cannot end before it starts');
    }
  });

  if (this.weeklyShifts.length === 0 && !this.dateOverrides.some((o) => o.isAvailable)) {
    invalidate('weeklyShifts', 'Add at least one weekly shift or one available date');
  }
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

// Slot lookup and cross-organization clash checks for one doctor.
DoctorAvailabilitySchema.index({ doctorId: 1, status: 1 });
// An organization's schedules, per doctor.
DoctorAvailabilitySchema.index({ organizationId: 1, doctorId: 1 });
// "My schedules" for the doctor.
DoctorAvailabilitySchema.index({ doctorUserId: 1 });

export const DoctorAvailability: Model<IDoctorAvailability> =
  mongoose.models.DoctorAvailability ||
  mongoose.model<IDoctorAvailability>('DoctorAvailability', DoctorAvailabilitySchema);
