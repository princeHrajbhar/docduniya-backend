import mongoose, { type FilterQuery } from 'mongoose';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { Appointment } from '../appointment/appointment.model.js';
import { safeReconcileAvailabilityIssues } from '../appointment/appointment.availability.js';
import { DoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { Organization, type IOrganization } from '../doctor-organization/organization.model.js';
import { OrganizationMembership } from '../doctor-organization/organizationMembership.model.js';
import { DEFAULTS, DoctorAvailability, type IDoctorAvailability } from './doctorAvailability.model.js';
import {
  addDays,
  coversInstant,
  daysBetween,
  findAvailableSlots,
  findClash,
  localDate,
  type ScheduleLike,
  type Slot,
} from './doctorAvailability.slots.js';
import { CLEARED_VALUES, DEFAULT_SLOT_RANGE_DAYS, MAX_SLOT_RANGE_DAYS, type Actor } from './doctorAvailability.types.js';
import type {
  CreateScheduleInput,
  ScheduleListQuery,
  SlotsQuery,
  TimeOffInput,
  UpdateScheduleInput,
} from './doctorAvailability.validation.js';

/** A schedule together with the organization it belongs to. */
export interface ManagedSchedule {
  schedule: IDoctorAvailability;
  organization: IOrganization;
}

const DOCTOR_SUMMARY_FIELDS = 'firstName lastName salutation doctorCode primarySpecialization';
const ORGANIZATION_SUMMARY_FIELDS = 'name organizationCode address.city';

export class DoctorAvailabilityService {
  // =========================================================================
  // Lookups
  // =========================================================================

  /**
   * A schedule the actor may manage: admins any; a doctor only those at organizations they
   * created. Anything else is reported as not found.
   */
  async resolve(actor: Actor, id: string): Promise<ManagedSchedule> {
    const schedule = await DoctorAvailability.findById(id);
    const organization = schedule ? await Organization.findById(schedule.organizationId) : null;
    if (!schedule || !organization || (!actor.isAdmin && String(organization.ownerUserId) !== actor.userId)) {
      throw new AppError('Schedule not found', 404, ErrorCode.BAD_REQUEST);
    }
    return { schedule, organization };
  }

  /** Schedules the actor manages (admins: all; organization creators: their organizations'). */
  async list(query: ScheduleListQuery, actor: Actor) {
    const filter: FilterQuery<IDoctorAvailability> = {};
    if (query.doctorId) filter.doctorId = query.doctorId;
    if (query.status) filter.status = query.status;
    if (actor.isAdmin) {
      if (query.organizationId) filter.organizationId = query.organizationId;
    } else {
      const owned = (await Organization.find({ ownerUserId: actor.userId }).select('_id').lean()).map((o) => String(o._id));
      const allowed = query.organizationId ? owned.filter((id) => id === query.organizationId) : owned;
      filter.organizationId = { $in: allowed };
    }

    const [schedules, total] = await Promise.all([
      DoctorAvailability.find(filter)
        .sort({ updatedAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .populate('doctorId', DOCTOR_SUMMARY_FIELDS)
        .populate('organizationId', ORGANIZATION_SUMMARY_FIELDS)
        .exec(),
      DoctorAvailability.countDocuments(filter),
    ]);
    return { schedules, total };
  }

  /** Read-only: every schedule about the signed-in doctor, at any organization. */
  async listForDoctorUser(userId: string): Promise<IDoctorAvailability[]> {
    return DoctorAvailability.find({ doctorUserId: userId })
      .sort({ effectiveFrom: -1, _id: -1 })
      .populate('organizationId', ORGANIZATION_SUMMARY_FIELDS)
      .exec();
  }

  // =========================================================================
  // Create / update / delete
  // =========================================================================

  async create(input: CreateScheduleInput, actor: Actor): Promise<IDoctorAvailability> {
    const organization = await Organization.findById(input.organizationId);
    if (!organization) throw new AppError('Organization not found', 404, ErrorCode.BAD_REQUEST);
    if (!actor.isAdmin && String(organization.ownerUserId) !== actor.userId) {
      throw new AppError("Only the organization's creator (or an admin) can manage its doctors' schedules", 403, ErrorCode.FORBIDDEN);
    }
    assertWritable(organization, actor);

    const doctor = await DoctorProfile.findById(input.doctorId).select('userId status practiceLocations._id');
    if (!doctor) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);
    if (doctor.status !== 'active') {
      throw new AppError(`This doctor's profile is ${doctor.status}; schedules cannot be created`, 400, ErrorCode.BAD_REQUEST);
    }
    await assertPractisesAt(organization, String(doctor._id), String(doctor.userId));
    assertPracticeLocation(doctor.practiceLocations, input.practiceLocationId);

    const schedule = new DoctorAvailability({
      ...input,
      doctorUserId: doctor.userId,
      timezone: input.timezone ?? organization.timezone ?? DEFAULTS.timezone,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    await this.validateAndCheckClashes(schedule);
    await this.save(schedule, actor);
    logger.info({ actorUserId: actor.userId, scheduleId: schedule._id, doctorId: input.doctorId, organizationId: input.organizationId }, 'Doctor schedule created');
    return schedule;
  }

  async update({ schedule, organization }: ManagedSchedule, changes: UpdateScheduleInput, actor: Actor): Promise<IDoctorAvailability> {
    assertWritable(organization, actor);

    if (changes.practiceLocationId) {
      const doctor = await DoctorProfile.findById(schedule.doctorId).select('practiceLocations._id');
      assertPracticeLocation(doctor?.practiceLocations ?? [], changes.practiceLocationId);
    }

    for (const [field, value] of Object.entries(changes)) {
      if (value === undefined) continue;
      if (value !== null) schedule.set(field, value);
      else if (Array.isArray(schedule.get(field))) schedule.set(field, []);
      else if (CLEARED_VALUES[field]) schedule.set(field, CLEARED_VALUES[field]());
      else if (field === 'timezone') schedule.set(field, organization.timezone ?? DEFAULTS.timezone);
      else schedule.set(field, undefined);
    }

    await this.validateAndCheckClashes(schedule);
    await this.save(schedule, actor);
    logger.info({ actorUserId: actor.userId, scheduleId: schedule._id, fields: Object.keys(changes) }, 'Doctor schedule updated');
    return schedule;
  }

  /** Refused while booked upcoming appointments fall inside this schedule (they would lose their time). */
  async remove({ schedule }: ManagedSchedule, actor: Actor): Promise<void> {
    const upcoming = await Appointment.find({
      doctorId: schedule.doctorId,
      organizationId: schedule.organizationId,
      status: { $in: ['confirmed', 'checked_in'] },
      scheduledStart: { $gte: new Date() },
    })
      .select('scheduledStart')
      .lean();
    const covered = upcoming.filter((a) => coversInstant(schedule.toObject() as ScheduleLike, a.scheduledStart));
    if (covered.length) {
      throw new AppError(
        `${covered.length} upcoming appointment(s) are booked in this schedule. Cancel or reschedule them first, ` +
          'or set an end date (effectiveUntil) so no new bookings are taken.',
        409,
        ErrorCode.DUPLICATE_ENTRY,
      );
    }

    await DoctorAvailability.deleteOne({ _id: schedule._id });
    logger.info({ actorUserId: actor.userId, scheduleId: schedule._id }, 'Doctor schedule deleted');
  }

  // =========================================================================
  // Time off (leave, holidays)
  // =========================================================================

  async addTimeOff(managed: ManagedSchedule, input: TimeOffInput, actor: Actor): Promise<IDoctorAvailability> {
    assertWritable(managed.organization, actor);
    const { _id: _ignored, ...entry } = input;
    managed.schedule.timeOff.push(entry);
    await this.validateAndCheckClashes(managed.schedule);
    await this.save(managed.schedule, actor);
    return managed.schedule;
  }

  async removeTimeOff(managed: ManagedSchedule, itemId: string, actor: Actor): Promise<IDoctorAvailability> {
    assertWritable(managed.organization, actor);
    const entries = managed.schedule.get('timeOff') as mongoose.Types.DocumentArray<mongoose.Types.Subdocument>;
    const entry = entries.id(itemId);
    if (!entry) throw new AppError('Time off entry not found', 404, ErrorCode.BAD_REQUEST);
    entry.deleteOne();
    // Working again on those days may clash with another organization's schedule.
    await this.validateAndCheckClashes(managed.schedule);
    await this.save(managed.schedule, actor);
    return managed.schedule;
  }

  // =========================================================================
  // Bookable slots
  // =========================================================================

  async slots(doctorId: string, query: SlotsQuery) {
    if (!(await DoctorProfile.exists({ _id: doctorId }))) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);

    const from = query.from ?? localDate(DEFAULTS.timezone);
    const to = query.to ?? addDays(from, DEFAULT_SLOT_RANGE_DAYS - 1);
    if (daysBetween(from, to) >= MAX_SLOT_RANGE_DAYS) {
      throw new AppError(`Ask for at most ${MAX_SLOT_RANGE_DAYS} days of slots at a time`, 400, ErrorCode.VALIDATION_ERROR);
    }

    const slots = await findAvailableSlots({ doctorId, from, to, organizationId: query.organizationId, mode: query.mode });
    const organizationIds = [...new Set(slots.map((s) => s.organizationId))];
    const organizations = organizationIds.length
      ? await Organization.find({ _id: { $in: organizationIds } }).select('name organizationCode phone address').lean()
      : [];
    return { from, to, slots, organizations };
  }

  // =========================================================================
  // Internals
  // =========================================================================

  /** Model rules first, then: the doctor cannot be scheduled in two places at the same time. */
  private async validateAndCheckClashes(schedule: IDoctorAvailability): Promise<void> {
    await schedule.validate();
    if (schedule.status !== 'active') return;

    const others = await DoctorAvailability.find({
      doctorId: schedule.doctorId,
      status: 'active',
      _id: { $ne: schedule._id },
    }).lean();
    const candidate = schedule.toObject() as ScheduleLike;
    const today = localDate(schedule.timezone);

    for (const other of others) {
      const clash = findClash(candidate, other as ScheduleLike, today);
      if (!clash) continue;
      const place = await Organization.findById(other.organizationId).select('name').lean();
      const format = (at: Date) =>
        new Intl.DateTimeFormat('en-GB', { timeZone: schedule.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      throw new AppError(
        `The doctor is already scheduled on ${clash.date} from ${format(clash.start)} to ${format(clash.end)} ` +
          `at ${place?.name ?? 'another organization'} (schedule "${other.name}"). A doctor cannot be in two places at once.`,
        409,
        ErrorCode.DUPLICATE_ENTRY,
      );
    }
  }

  private async save(schedule: IDoctorAvailability, actor: Actor): Promise<void> {
    schedule.set('updatedBy', actor.userId);
    try {
      await schedule.save();
      // Booked appointments the doctor can no longer attend get flagged (or un-flagged).
      await safeReconcileAvailabilityIssues({ doctorId: schedule.doctorId });
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) {
        throw new AppError('This schedule was changed by someone else. Reload it and try again.', 409, ErrorCode.DUPLICATE_ENTRY);
      }
      throw error;
    }
  }
}

// ===========================================================================
// Rules
// ===========================================================================

/** Organization creators cannot change schedules while their organization is inactive or suspended. */
function assertWritable(organization: IOrganization, actor: Actor): void {
  if (!actor.isAdmin && organization.status !== 'active') {
    throw new AppError(
      `This organization is ${organization.status}; its schedules cannot be changed. Please contact support.`,
      403,
      ErrorCode.FORBIDDEN,
    );
  }
}

/** The doctor must be the organization's creator or an active member of it. */
async function assertPractisesAt(organization: IOrganization, doctorId: string, doctorUserId: string): Promise<void> {
  if (String(organization.ownerUserId) === doctorUserId) return;
  const member = await OrganizationMembership.exists({ organizationId: organization._id, doctorId, status: 'active' });
  if (!member) {
    throw new AppError('This doctor is not a member of the organization', 400, ErrorCode.BAD_REQUEST);
  }
}

function assertPracticeLocation(locations: readonly unknown[], practiceLocationId?: string): void {
  if (!practiceLocationId) return;
  if (!locations.some((location) => String((location as { _id?: unknown })._id) === practiceLocationId)) {
    throw new AppError("practiceLocationId is not one of this doctor's practice locations", 400, ErrorCode.BAD_REQUEST);
  }
}

// ===========================================================================
// Cascades
// ===========================================================================

/** Called when an organization is deleted. */
export async function deleteSchedulesForOrganization(organizationId: unknown): Promise<void> {
  await DoctorAvailability.deleteMany({ organizationId });
}

/** Called when a doctor profile is deleted. */
export async function deleteSchedulesForDoctor(doctorId: unknown): Promise<void> {
  await DoctorAvailability.deleteMany({ doctorId });
}

export type { Slot };
