import type { Types } from 'mongoose';
import { Appointment } from '../appointment/appointment.model.js';
import { DoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { Organization } from '../doctor-organization/organization.model.js';
import { OrganizationMembership } from '../doctor-organization/organizationMembership.model.js';
import {
  DoctorAvailability,
  toMinutes,
  type IDoctorAvailability,
  type Shift,
} from './doctorAvailability.model.js';

/**
 * Turns schedules into concrete bookable time slots.
 * Everything a patient can book comes from here, so a booking can only land in time the
 * doctor has scheduled, outside breaks, leave and other bookings.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/** The parts of a schedule the slot maths needs (a document or a plain object). */
export type ScheduleLike = Pick<
  IDoctorAvailability,
  | 'organizationId'
  | 'practiceLocationId'
  | 'consultationModes'
  | 'timezone'
  | 'effectiveFrom'
  | 'effectiveUntil'
  | 'slotDurationMinutes'
  | 'bufferMinutes'
  | 'maxPatientsPerSlot'
  | 'weeklyShifts'
  | 'dateOverrides'
  | 'timeOff'
> & { _id?: Types.ObjectId | string; bookingWindow?: IDoctorAvailability['bookingWindow'] };

export interface Slot {
  scheduleId: string;
  organizationId: string;
  practiceLocationId: string | null;
  /** Local date and times in the schedule's time zone. */
  date: string;
  startTime: string;
  endTime: string;
  timezone: string;
  start: Date;
  end: Date;
  consultationModes: string[];
  capacity: number;
  remaining: number;
}

// ===========================================================================
// Date & time-zone helpers (no external library)
// ===========================================================================

/** Offset of `timeZone` from UTC at `at`, in ms (e.g. +5:30 for Asia/Kolkata). */
function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Local date + wall-clock minutes in `timeZone` -> the real instant. */
export function zonedToUtc(date: string, minutes: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const wallClock = Date.UTC(y, m - 1, d) + minutes * MINUTE_MS;
  const firstGuess = wallClock - offsetMs(new Date(wallClock), timeZone);
  const corrected = wallClock - offsetMs(new Date(firstGuess), timeZone);
  return new Date(corrected);
}

/** Today's local date (YYYY-MM-DD) in `timeZone`. */
export function localDate(timeZone: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const ms = (value: string) => {
    const [y, m, d] = value.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((ms(to) - ms(from)) / DAY_MS);
}

function weekdayOf(date: string): (typeof WEEKDAYS)[number] {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

const hhmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// ===========================================================================
// Schedule -> shifts -> slots
// ===========================================================================

/** Shifts the doctor works on a local date under this schedule (ignores the active/paused status). */
export function shiftsOn(schedule: ScheduleLike, date: string): Shift[] {
  if (date < schedule.effectiveFrom) return [];
  if (schedule.effectiveUntil && date > schedule.effectiveUntil) return [];
  if (schedule.timeOff.some((off) => date >= off.startDate && date <= off.endDate)) return [];
  const override = schedule.dateOverrides.find((o) => o.date === date);
  if (override) return override.isAvailable ? override.shifts : [];
  const weekday = weekdayOf(date);
  return schedule.weeklyShifts.filter((shift) => shift.dayOfWeek === weekday);
}

/** Working intervals on a date as real instants (used for clash and coverage checks). */
export function workingIntervalsOn(schedule: ScheduleLike, date: string): Array<{ start: Date; end: Date }> {
  return shiftsOn(schedule, date).map((shift) => ({
    start: zonedToUtc(date, toMinutes(shift.startTime), schedule.timezone),
    end: zonedToUtc(date, toMinutes(shift.endTime), schedule.timezone),
  }));
}

/** Every slot of a date, before bookings and the booking window are applied. */
export function slotsOn(schedule: ScheduleLike, date: string): Slot[] {
  const slots: Slot[] = [];
  for (const shift of shiftsOn(schedule, date)) {
    const duration = shift.slotDurationMinutes ?? schedule.slotDurationMinutes;
    const capacity = shift.maxPatientsPerSlot ?? schedule.maxPatientsPerSlot;
    const modes = shift.consultationModes?.length ? shift.consultationModes : schedule.consultationModes;
    const end = toMinutes(shift.endTime);
    const breaks = (shift.breaks ?? [])
      .map((b) => ({ start: toMinutes(b.startTime), end: toMinutes(b.endTime) }))
      .sort((a, b) => a.start - b.start);

    let cursor = toMinutes(shift.startTime);
    while (cursor + duration <= end) {
      const clash = breaks.find((b) => cursor < b.end && cursor + duration > b.start);
      if (clash) {
        cursor = clash.end; // resume right after the break
        continue;
      }
      slots.push({
        scheduleId: String(schedule._id ?? ''),
        organizationId: String(schedule.organizationId),
        practiceLocationId: schedule.practiceLocationId ? String(schedule.practiceLocationId) : null,
        date,
        startTime: hhmm(cursor),
        endTime: hhmm(cursor + duration),
        timezone: schedule.timezone,
        start: zonedToUtc(date, cursor, schedule.timezone),
        end: zonedToUtc(date, cursor + duration, schedule.timezone),
        consultationModes: [...modes],
        capacity,
        remaining: capacity,
      });
      cursor += duration + schedule.bufferMinutes;
    }
  }
  return slots;
}

/** True when the instant falls inside one of the schedule's shifts. */
export function coversInstant(schedule: ScheduleLike, instant: Date): boolean {
  const date = localDate(schedule.timezone, instant);
  return workingIntervalsOn(schedule, date).some(({ start, end }) => instant >= start && instant < end);
}

/** How far ahead clashes between two schedules are searched. */
const CLASH_HORIZON_DAYS = 366;

/**
 * First moment two schedules of the same doctor would have them in two places at once,
 * or null. Compares real instants, so overrides, leave and time zones are all respected.
 */
export function findClash(a: ScheduleLike, b: ScheduleLike, today: string): { date: string; start: Date; end: Date } | null {
  const from = [a.effectiveFrom, b.effectiveFrom, addDays(today, -1)].sort().at(-1)!;
  const untils = [a.effectiveUntil, b.effectiveUntil, addDays(from, CLASH_HORIZON_DAYS)].filter(Boolean) as string[];
  const until = untils.sort()[0];
  for (let date = from; date <= until; date = addDays(date, 1)) {
    const first = workingIntervalsOn(a, date);
    if (!first.length) continue;
    // The other schedule may be in another time zone: look at its neighbouring local dates too.
    const second = [addDays(date, -1), date, addDays(date, 1)].flatMap((d) => workingIntervalsOn(b, d));
    for (const x of first) {
      const y = second.find((s) => x.start < s.end && s.start < x.end);
      if (y) return { date, start: x.start > y.start ? x.start : y.start, end: x.end < y.end ? x.end : y.end };
    }
  }
  return null;
}

// ===========================================================================
// Bookable slots
// ===========================================================================

export interface SlotQuery {
  doctorId: string;
  /** Local dates, inclusive. */
  from: string;
  to: string;
  organizationId?: string;
  mode?: string;
  now?: Date;
  /** Ignore this appointment's own seat (used when confirming or rescheduling it). */
  excludeAppointmentId?: string;
  /** Front desk / admin: allow slots starting soon (walk-ins). Past slots are never bookable. */
  ignoreMinNotice?: boolean;
}

/**
 * Appointments that occupy the doctor's time: everything holding a slot, except holds
 * whose checkout time already ran out (they are released even before the sweeper runs).
 */
export function occupyingFilter(now: Date) {
  return { holdsSlot: true, $or: [{ status: { $ne: 'held' } }, { expiresAt: { $gt: now } }] };
}

/**
 * Free slots a patient can book: only for an active, verified doctor, at active, verified
 * organizations the doctor belongs to, inside the booking window and not already full.
 * A booking at another organization (or online) blocks the overlapping time everywhere.
 */
export async function findAvailableSlots(query: SlotQuery): Promise<Slot[]> {
  const now = query.now ?? new Date();
  const doctor = await DoctorProfile.findById(query.doctorId).select('userId status verificationStatus').lean();
  if (!doctor || doctor.status !== 'active' || doctor.verificationStatus !== 'verified') return [];

  const schedules = await DoctorAvailability.find({
    doctorId: query.doctorId,
    status: 'active',
    ...(query.organizationId ? { organizationId: query.organizationId } : {}),
  }).lean();
  if (!schedules.length) return [];

  const bookableOrganizations = await bookableOrganizationIds(
    query.doctorId,
    String(doctor.userId),
    schedules.map((s) => s.organizationId),
  );

  const slots: Slot[] = [];
  for (const schedule of schedules) {
    if (!bookableOrganizations.has(String(schedule.organizationId))) continue;
    const earliest = now.getTime() + (query.ignoreMinNotice ? 0 : (schedule.bookingWindow?.minNoticeMinutes ?? 0) * MINUTE_MS);
    const latest = now.getTime() + (schedule.bookingWindow?.maxAdvanceDays ?? 0) * DAY_MS;
    for (let date = query.from; date <= query.to; date = addDays(date, 1)) {
      for (const slot of slotsOn(schedule as ScheduleLike, date)) {
        if (slot.start.getTime() < earliest || slot.start.getTime() > latest) continue;
        if (query.mode && !slot.consultationModes.includes(query.mode)) continue;
        slots.push(slot);
      }
    }
  }
  if (!slots.length) return [];

  const rangeStart = new Date(Math.min(...slots.map((s) => s.start.getTime())));
  const rangeEnd = new Date(Math.max(...slots.map((s) => s.end.getTime())));
  const booked = await Appointment.find({
    doctorId: query.doctorId,
    ...occupyingFilter(now),
    ...(query.excludeAppointmentId ? { _id: { $ne: query.excludeAppointmentId } } : {}),
    scheduledStart: { $lt: rangeEnd },
    scheduledEnd: { $gt: rangeStart },
  })
    .select('scheduledStart scheduledEnd organizationId')
    .lean();

  const seen = new Set<number>();
  const free: Slot[] = [];
  for (const slot of slots.sort((a, b) => a.start.getTime() - b.start.getTime())) {
    if (seen.has(slot.start.getTime())) continue;
    const overlapping = booked.filter((a) => a.scheduledStart < slot.end && a.scheduledEnd > slot.start);
    if (overlapping.some((a) => String(a.organizationId ?? '') !== slot.organizationId)) continue; // busy elsewhere
    const remaining = slot.capacity - overlapping.length;
    if (remaining <= 0) continue;
    seen.add(slot.start.getTime());
    free.push({ ...slot, remaining });
  }
  return free;
}

/**
 * For the booking flow: the free slot that starts exactly at `start`, or null.
 * Book only what this returns, so every appointment falls in the doctor's available time.
 */
export async function findBookableSlot(
  doctorId: string,
  start: Date,
  options: { organizationId?: string; mode?: string; now?: Date; excludeAppointmentId?: string; ignoreMinNotice?: boolean } = {},
): Promise<Slot | null> {
  const day = start.toISOString().slice(0, 10);
  const slots = await findAvailableSlots({ doctorId, from: addDays(day, -1), to: addDays(day, 1), ...options });
  return slots.find((slot) => slot.start.getTime() === start.getTime()) ?? null;
}

/** Organizations (from `candidates`) that are active + verified and where the doctor is owner or an active member. */
export async function bookableOrganizationIds(
  doctorId: string,
  doctorUserId: string,
  candidates: Array<Types.ObjectId | string>,
): Promise<Set<string>> {
  const [organizations, memberOf] = await Promise.all([
    Organization.find({ _id: { $in: candidates }, status: 'active', verificationStatus: 'verified' }).select('ownerUserId').lean(),
    OrganizationMembership.distinct('organizationId', { doctorId, status: 'active', organizationId: { $in: candidates } }),
  ]);
  const members = new Set(memberOf.map(String));
  return new Set(
    organizations
      .filter((o) => String(o.ownerUserId) === doctorUserId || members.has(String(o._id)))
      .map((o) => String(o._id)),
  );
}
