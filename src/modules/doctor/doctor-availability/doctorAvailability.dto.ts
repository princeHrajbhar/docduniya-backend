import { DAYS_OF_WEEK } from '../doctor-profile/doctorProfile.model.js';
import type { IDoctorAvailability } from './doctorAvailability.model.js';
import type { Slot } from './doctorAvailability.slots.js';

type Populated = { _id?: unknown } & Record<string, unknown>;

/** A ref that may be a raw ObjectId or a populated document. */
function refOf(value: unknown, pick: (doc: Populated) => Record<string, unknown>) {
  const doc = value as Populated | null;
  return doc && typeof doc === 'object' && doc._id ? { id: String(doc._id), ...pick(doc) } : { id: String(value) };
}

const doctorOf = (value: unknown) =>
  refOf(value, (d) => ({
    name: ['Dr.', d.firstName, d.lastName].filter(Boolean).join(' '),
    doctorCode: d.doctorCode,
    primarySpecialization: d.primarySpecialization,
  }));

const organizationOf = (value: unknown) =>
  refOf(value, (o) => ({
    name: o.name,
    organizationCode: o.organizationCode,
    city: (o.address as { city?: string } | undefined)?.city,
  }));

/** e.g. { monday: ["09:00-13:00", "17:00-20:00"], ... } for quick display. */
function weeklyHours(schedule: IDoctorAvailability): Record<string, string[]> {
  const hours: Record<string, string[]> = {};
  for (const day of DAYS_OF_WEEK) {
    const shifts = schedule.weeklyShifts
      .filter((s) => s.dayOfWeek === day)
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map((s) => `${s.startTime}-${s.endTime}`);
    if (shifts.length) hours[day] = shifts;
  }
  return hours;
}

/** Full schedule, returned to the organization creator, admins and the doctor themself. */
export function toScheduleResponse(schedule: IDoctorAvailability) {
  const plain = JSON.parse(JSON.stringify(schedule.toObject())) as Record<string, unknown>;
  delete plain.__v;
  return {
    ...plain,
    id: String(schedule._id),
    doctorId: doctorOf(schedule.doctorId).id,
    organizationId: organizationOf(schedule.organizationId).id,
    organization: organizationOf(schedule.organizationId),
    weeklyHours: weeklyHours(schedule),
  };
}

/** Compact row for lists. */
export function toScheduleSummary(schedule: IDoctorAvailability) {
  return {
    id: String(schedule._id),
    name: schedule.name,
    doctor: doctorOf(schedule.doctorId),
    organization: organizationOf(schedule.organizationId),
    status: schedule.status,
    consultationModes: schedule.consultationModes,
    timezone: schedule.timezone,
    effectiveFrom: schedule.effectiveFrom,
    effectiveUntil: schedule.effectiveUntil ?? null,
    slotDurationMinutes: schedule.slotDurationMinutes,
    maxPatientsPerSlot: schedule.maxPatientsPerSlot,
    weeklyHours: weeklyHours(schedule),
    upcomingTimeOff: schedule.timeOff.filter((t) => t.endDate >= new Date().toISOString().slice(0, 10)).length,
    updatedAt: schedule.updatedAt,
  };
}

/** Free slots grouped by local date, for the booking screen. Only times, never schedule internals. */
export function toSlotsResponse(result: {
  from: string;
  to: string;
  slots: Slot[];
  organizations: Array<Record<string, any>>;
}) {
  const days = new Map<string, Array<Record<string, unknown>>>();
  for (const slot of result.slots) {
    const list = days.get(slot.date) ?? [];
    list.push({
      start: slot.start.toISOString(),
      end: slot.end.toISOString(),
      startTime: slot.startTime,
      endTime: slot.endTime,
      timezone: slot.timezone,
      organizationId: slot.organizationId,
      practiceLocationId: slot.practiceLocationId,
      consultationModes: slot.consultationModes,
      remaining: slot.remaining,
    });
    days.set(slot.date, list);
  }
  return {
    from: result.from,
    to: result.to,
    totalSlots: result.slots.length,
    days: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, slots]) => ({ date, slots })),
    organizations: result.organizations.map((o) => ({
      id: String(o._id),
      name: o.name,
      organizationCode: o.organizationCode,
      phone: o.phone,
      address: o.address,
    })),
  };
}
