import mongoose, { type FilterQuery } from 'mongoose';
import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { logger } from '../../../config/Logger.js';
import { DoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { DoctorAvailability } from '../doctor-availability/doctorAvailability.model.js';
import { Appointment } from '../appointment/appointment.model.js';
import { reconcileAvailabilityIssues, safeReconcileAvailabilityIssues } from '../appointment/appointment.availability.js';
import { Organization, type IOrganization } from './organization.model.js';
import {
  LIMITS,
  OrganizationMembership,
  type IOrganizationMembership,
  type MembershipStatusChange,
} from './organizationMembership.model.js';
import type { Actor } from './organization.types.js';
import type {
  DoctorAcceptInput,
  DoctorLookupQuery,
  EndInput,
  InvitationInput,
  JoinRequestInput,
  MembershipListQuery,
  MembershipUpdateInput,
  OrganizationAcceptInput,
  RespondInput,
} from './organizationMembership.validation.js';

/**
 * Doctor <-> organization membership.
 *
 *   doctor requests  -> organization accepts -> active
 *   organization invites -> doctor accepts   -> active
 *   active -> doctor leaves / organization (or admin) removes
 *
 * Unanswered requests and invitations expire after REQUEST_TTL_DAYS.
 * Joining links the doctor's practice location to the organization and counts them in
 * `stats.activeDoctors`. Leaving undoes that, pauses the doctor's schedules there and flags
 * (and notifies) their upcoming appointments there.
 */

export type MembershipPerspective = 'doctor' | 'organization' | 'admin';

export const MEMBERSHIP_RULES = {
  REQUEST_TTL_DAYS: 30,
  MAX_PENDING_REQUESTS_PER_DOCTOR: 20,
  MAX_PENDING_INVITES_PER_ORGANIZATION: 100,
} as const;

const DAY_MS = 86_400_000;
const ORGANIZATION_FIELDS = 'name organizationCode type address.city status verificationStatus';
const DOCTOR_FIELDS = 'firstName lastName salutation doctorCode primarySpecialization status verificationStatus';

export interface EndResult {
  membership: IOrganizationMembership;
  /** Upcoming appointments at the organization that are now flagged for rescheduling. */
  affectedAppointments: number;
}

export class OrganizationMembershipService {
  // =========================================================================
  // Lookups
  // =========================================================================

  /** A membership the caller is a party to (or any, for admins). Anything else is "not found". */
  async resolve(perspective: MembershipPerspective, actor: Actor, id: string): Promise<IOrganizationMembership> {
    await expireLapsedMemberships({ _id: id });
    const membership = await OrganizationMembership.findById(id);
    if (!membership || !(await canSee(perspective, actor, membership))) {
      throw new AppError('Membership not found', 404, ErrorCode.BAD_REQUEST);
    }
    return membership;
  }

  async list(perspective: MembershipPerspective, actor: Actor, query: MembershipListQuery) {
    const filter: FilterQuery<IOrganizationMembership> = {};
    if (perspective === 'doctor') filter.doctorUserId = actor.userId;
    if (perspective === 'organization') {
      const owned = (await Organization.find({ ownerUserId: actor.userId }).select('_id').lean()).map((o) => String(o._id));
      filter.organizationId = { $in: query.organizationId ? owned.filter((id) => id === query.organizationId) : owned };
    } else if (query.organizationId) {
      filter.organizationId = query.organizationId;
    }
    if (query.doctorId && perspective !== 'doctor') filter.doctorId = query.doctorId;
    if (query.status) filter.status = { $in: query.status };
    if (query.initiatedBy) filter.initiatedBy = query.initiatedBy;

    await expireLapsedMemberships(filter);
    const [memberships, total] = await Promise.all([
      OrganizationMembership.find(filter)
        .sort({ updatedAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .populate('organizationId', ORGANIZATION_FIELDS)
        .populate('doctorId', DOCTOR_FIELDS)
        .exec(),
      OrganizationMembership.countDocuments(filter),
    ]);
    return { memberships, total };
  }

  /** Organization side: find doctors to invite, with their current link to the organization. */
  async lookupDoctors(actor: Actor, query: DoctorLookupQuery) {
    if (query.organizationId) await ownedOrganization(actor, query.organizationId);
    const and: FilterQuery<unknown>[] = [{ status: 'active' }];
    if (query.search) {
      const search = new RegExp(escapeRegExp(query.search), 'i');
      and.push({ $or: [{ firstName: search }, { lastName: search }, { doctorCode: search }, { primarySpecialization: search }] });
    }
    if (query.specialization) {
      const specialization = new RegExp(escapeRegExp(query.specialization), 'i');
      and.push({ $or: [{ primarySpecialization: specialization }, { additionalSpecializations: specialization }] });
    }
    if (query.city) {
      const city = new RegExp(`^${escapeRegExp(query.city)}$`, 'i');
      and.push({ $or: [{ 'practiceLocations.address.city': city }, { 'address.city': city }] });
    }
    const filter = { $and: and };
    const [doctors, total] = await Promise.all([
      DoctorProfile.find(filter)
        .select(`${DOCTOR_FIELDS} additionalSpecializations practiceStartYear address.city ratingSummary`)
        .sort({ 'ratingSummary.averageRating': -1, _id: 1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean(),
      DoctorProfile.countDocuments(filter),
    ]);

    const links = new Map<string, { id: string; status: string; initiatedBy: string }>();
    if (query.organizationId) {
      const open = await OrganizationMembership.find({
        organizationId: query.organizationId,
        doctorId: { $in: doctors.map((d) => d._id) },
        isOpen: true,
      }).select('doctorId status initiatedBy').lean();
      for (const m of open) links.set(String(m.doctorId), { id: String(m._id), status: m.status, initiatedBy: m.initiatedBy });
    }
    return { doctors, total, links };
  }

  // =========================================================================
  // Start: request or invitation
  // =========================================================================

  async requestToJoin(doctorUserId: string, input: JoinRequestInput): Promise<IOrganizationMembership> {
    const doctor = await DoctorProfile.findOne({ userId: doctorUserId }).select('userId status practiceLocations._id practiceLocations.organizationId');
    if (!doctor) throw new AppError('Create your doctor profile before joining an organization', 400, ErrorCode.BAD_REQUEST);
    if (doctor.status !== 'active') throw new AppError(`Your doctor profile is ${doctor.status}`, 403, ErrorCode.FORBIDDEN);

    const organization = await Organization.findOne({ _id: input.organizationId, isListed: true, status: 'active', verificationStatus: 'verified' });
    if (!organization) throw new AppError('Organization not found', 404, ErrorCode.BAD_REQUEST);
    if (!organization.isAcceptingJoinRequests) {
      throw new AppError('This organization is not accepting join requests right now', 400, ErrorCode.BAD_REQUEST);
    }
    if (String(organization.ownerUserId) === doctorUserId) {
      throw new AppError('You created this organization, so you already practise there', 400, ErrorCode.BAD_REQUEST);
    }
    assertPracticeLocation(doctor.practiceLocations, input.practiceLocationId, String(organization._id));
    await assertNoOpenLink(String(organization._id), String(doctor._id), 'doctor');

    const pending = await OrganizationMembership.countDocuments({ doctorId: doctor._id, initiatedBy: 'doctor', status: 'pending' });
    if (pending >= MEMBERSHIP_RULES.MAX_PENDING_REQUESTS_PER_DOCTOR) {
      throw new AppError('You have too many pending join requests. Withdraw some first.', 429, ErrorCode.BOOKING_LIMIT);
    }

    const now = new Date();
    const membership = await create({
      organizationId: organization._id,
      doctorId: doctor._id,
      doctorUserId,
      initiatedBy: 'doctor',
      initiatedByUserId: doctorUserId,
      doctorAcceptedAt: now,
      expiresAt: new Date(now.getTime() + MEMBERSHIP_RULES.REQUEST_TTL_DAYS * DAY_MS),
      message: input.message,
      practiceLocationId: input.practiceLocationId,
      designation: input.designation,
      department: input.department,
      employmentType: input.employmentType,
      status: 'pending',
      statusHistory: [{ to: 'pending', changedByRole: 'doctor', changedByUserId: doctorUserId, changedAt: now }],
    });
    logger.info({ membershipId: membership._id, organizationId: organization._id, doctorUserId }, 'Doctor asked to join an organization');
    return membership;
  }

  async invite(actor: Actor, input: InvitationInput): Promise<IOrganizationMembership> {
    const organization = await ownedOrganization(actor, input.organizationId);
    if (organization.status !== 'active' || organization.verificationStatus !== 'verified') {
      throw new AppError('Only active organizations verified by an admin can invite doctors', 400, ErrorCode.BAD_REQUEST);
    }
    const doctor = await DoctorProfile.findById(input.doctorId).select('userId status');
    if (!doctor) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);
    if (doctor.status !== 'active') throw new AppError(`This doctor's profile is ${doctor.status}`, 400, ErrorCode.BAD_REQUEST);
    if (String(doctor.userId) === String(organization.ownerUserId)) {
      throw new AppError('The organization creator already practises at the organization', 400, ErrorCode.BAD_REQUEST);
    }
    await assertNoOpenLink(String(organization._id), String(doctor._id), 'organization');

    const pending = await OrganizationMembership.countDocuments({ organizationId: organization._id, initiatedBy: 'organization', status: 'pending' });
    if (pending >= MEMBERSHIP_RULES.MAX_PENDING_INVITES_PER_ORGANIZATION) {
      throw new AppError('This organization has too many pending invitations. Withdraw some first.', 429, ErrorCode.BOOKING_LIMIT);
    }

    const now = new Date();
    const role = actor.isAdmin ? 'admin' : 'organization';
    const membership = await create({
      organizationId: organization._id,
      doctorId: doctor._id,
      doctorUserId: doctor.userId,
      initiatedBy: 'organization',
      initiatedByUserId: actor.userId,
      organizationAcceptedAt: now,
      organizationAcceptedBy: actor.userId,
      expiresAt: new Date(now.getTime() + MEMBERSHIP_RULES.REQUEST_TTL_DAYS * DAY_MS),
      message: input.message,
      designation: input.designation,
      department: input.department,
      employmentType: input.employmentType,
      isFeatured: input.isFeatured ?? false,
      status: 'pending',
      statusHistory: [{ to: 'pending', changedByRole: role, changedByUserId: actor.userId, changedAt: now }],
    });
    logger.info({ membershipId: membership._id, organizationId: organization._id, doctorId: doctor._id }, 'Organization invited a doctor');
    return membership;
  }

  // =========================================================================
  // Answer: accept / reject / withdraw
  // =========================================================================

  /** The doctor accepts an organization's invitation. */
  async acceptInvitation(membership: IOrganizationMembership, actor: Actor, input: DoctorAcceptInput): Promise<IOrganizationMembership> {
    assertPending(membership, 'organization', 'Only an invitation from the organization can be accepted here');
    const doctor = await DoctorProfile.findById(membership.doctorId).select('status practiceLocations._id practiceLocations.organizationId');
    if (!doctor || doctor.status !== 'active') throw new AppError('Your doctor profile is not active', 403, ErrorCode.FORBIDDEN);
    const organization = await Organization.findById(membership.organizationId).select('status');
    if (!organization || organization.status !== 'active') {
      throw new AppError('This organization is not active any more', 409, ErrorCode.BOOKING_CONFLICT);
    }
    assertPracticeLocation(doctor.practiceLocations, input.practiceLocationId, String(membership.organizationId));

    const now = new Date();
    membership.doctorAcceptedAt = now;
    if (input.practiceLocationId) membership.set('practiceLocationId', input.practiceLocationId);
    activate(membership, now, actor.userId, input.message);
    record(membership, 'pending', 'active', 'doctor', actor.userId, now);
    await save(membership);
    await onJoined(membership);
    return membership;
  }

  /** The organization (or an admin) accepts a doctor's join request. */
  async acceptRequest(membership: IOrganizationMembership, actor: Actor, input: OrganizationAcceptInput): Promise<IOrganizationMembership> {
    assertPending(membership, 'doctor', "Only a doctor's join request can be accepted here");
    const doctor = await DoctorProfile.findById(membership.doctorId).select('status');
    if (!doctor || doctor.status !== 'active') {
      throw new AppError("This doctor's profile is not active any more", 409, ErrorCode.BOOKING_CONFLICT);
    }
    const now = new Date();
    membership.organizationAcceptedAt = now;
    membership.set('organizationAcceptedBy', actor.userId);
    for (const field of ['designation', 'department', 'employmentType'] as const) {
      if (input[field] !== undefined) membership.set(field, input[field]);
    }
    activate(membership, now, actor.userId, input.message);
    record(membership, 'pending', 'active', actor.isAdmin ? 'admin' : 'organization', actor.userId, now);
    await save(membership);
    await onJoined(membership);
    return membership;
  }

  /** The side that did NOT start it says no. */
  async reject(membership: IOrganizationMembership, perspective: MembershipPerspective, actor: Actor, input: RespondInput) {
    const answeringSide = perspective === 'doctor' ? 'organization' : 'doctor';
    assertPending(membership, answeringSide, perspective === 'doctor' ? 'You can only reject an invitation' : 'You can only reject a join request');
    return this.close(membership, 'rejected', perspective, actor, input.message);
  }

  /** The side that started it takes it back. */
  async withdraw(membership: IOrganizationMembership, perspective: MembershipPerspective, actor: Actor, input: RespondInput) {
    const startingSide = perspective === 'doctor' ? 'doctor' : 'organization';
    assertPending(membership, startingSide, perspective === 'doctor' ? 'You can only withdraw your own request' : 'You can only withdraw your own invitation');
    return this.close(membership, 'withdrawn', perspective, actor, input.message);
  }

  // =========================================================================
  // End: leave / remove
  // =========================================================================

  async leave(membership: IOrganizationMembership, actor: Actor, input: EndInput): Promise<EndResult> {
    return this.end(membership, 'left', 'doctor', actor, input.reason);
  }

  async remove(membership: IOrganizationMembership, perspective: MembershipPerspective, actor: Actor, input: EndInput): Promise<EndResult> {
    return this.end(membership, 'removed', perspective === 'admin' ? 'admin' : 'organization', actor, input.reason);
  }

  /** The doctor's role at the organization (organization side or admin). */
  async update(membership: IOrganizationMembership, actor: Actor, input: MembershipUpdateInput): Promise<IOrganizationMembership> {
    if (!['pending', 'active'].includes(membership.status)) {
      throw new AppError(`A ${membership.status} membership cannot be changed`, 409, ErrorCode.BOOKING_CONFLICT);
    }
    for (const [field, value] of Object.entries(input)) {
      if (value === undefined) continue;
      membership.set(field, value === null ? undefined : value);
    }
    await save(membership);
    logger.info({ actorUserId: actor.userId, membershipId: membership._id }, 'Membership updated');
    return membership;
  }

  // =========================================================================
  // Internals
  // =========================================================================

  private async close(
    membership: IOrganizationMembership,
    to: 'rejected' | 'withdrawn',
    perspective: MembershipPerspective,
    actor: Actor,
    message?: string,
  ): Promise<IOrganizationMembership> {
    const now = new Date();
    membership.status = to;
    membership.respondedAt = now;
    membership.set('respondedByUserId', actor.userId);
    if (message) membership.responseMessage = message;
    membership.set('expiresAt', undefined);
    record(membership, 'pending', to, perspective, actor.userId, now, message);
    await save(membership);
    logger.info({ actorUserId: actor.userId, membershipId: membership._id, status: to }, 'Membership closed');
    return membership;
  }

  private async end(
    membership: IOrganizationMembership,
    to: 'left' | 'removed',
    role: 'doctor' | 'organization' | 'admin',
    actor: Actor,
    reason?: string,
  ): Promise<EndResult> {
    if (membership.status !== 'active') {
      throw new AppError(`Only an active membership can end; this one is ${membership.status}`, 409, ErrorCode.BOOKING_CONFLICT);
    }
    const now = new Date();
    membership.status = to;
    membership.endedAt = now;
    membership.endedByRole = role;
    membership.set('endedByUserId', actor.userId);
    if (reason) membership.endReason = reason;
    record(membership, 'active', to, role, actor.userId, now, reason);
    await save(membership);
    const affectedAppointments = await onEnded(membership);
    logger.info({ actorUserId: actor.userId, membershipId: membership._id, status: to, affectedAppointments }, 'Membership ended');
    return { membership, affectedAppointments };
  }
}

// ===========================================================================
// Side effects
// ===========================================================================

async function onJoined(membership: IOrganizationMembership): Promise<void> {
  await Organization.updateOne({ _id: membership.organizationId }, { $inc: { 'stats.activeDoctors': 1 } });
  if (membership.practiceLocationId) {
    await DoctorProfile.updateOne(
      { _id: membership.doctorId, 'practiceLocations._id': membership.practiceLocationId },
      { $set: { 'practiceLocations.$.organizationId': membership.organizationId }, $inc: { __v: 1 } },
    );
  }
  await safeReconcileAvailabilityIssues({ doctorId: membership.doctorId });
  logger.info({ membershipId: membership._id }, 'Doctor joined an organization');
}

/** Undo the join; returns how many upcoming appointments there are now flagged. */
async function onEnded(membership: IOrganizationMembership): Promise<number> {
  await Organization.updateOne(
    { _id: membership.organizationId, 'stats.activeDoctors': { $gt: 0 } },
    { $inc: { 'stats.activeDoctors': -1 } },
  );
  await DoctorProfile.updateOne(
    { _id: membership.doctorId },
    { $unset: { 'practiceLocations.$[location].organizationId': 1 }, $inc: { __v: 1 } },
    { arrayFilters: [{ 'location.organizationId': membership.organizationId }] },
  );
  // No new bookings there; existing ones get flagged so patients can reschedule.
  await DoctorAvailability.updateMany(
    { doctorId: membership.doctorId, organizationId: membership.organizationId, status: 'active' },
    { $set: { status: 'paused', notes: 'Paused automatically: the doctor is no longer a member of this organization' }, $inc: { __v: 1 } },
  );
  try {
    await reconcileAvailabilityIssues({ doctorId: membership.doctorId });
  } catch (error) {
    logger.error({ error, membershipId: membership._id }, 'Could not flag appointments after a doctor left');
  }
  return Appointment.countDocuments({
    doctorId: membership.doctorId,
    organizationId: membership.organizationId,
    status: 'confirmed',
    scheduledStart: { $gt: new Date() },
    availabilityIssue: { $exists: true },
  });
}

/** Expires unanswered requests / invitations (lazily before reads, and by the sweeper). */
export async function expireLapsedMemberships(filter: FilterQuery<IOrganizationMembership> = {}): Promise<number> {
  const now = new Date();
  const result = await OrganizationMembership.updateMany(
    { ...filter, status: 'pending', expiresAt: { $lte: now } },
    {
      $set: { status: 'expired' },
      $push: {
        statusHistory: {
          $each: [{ from: 'pending', to: 'expired', changedByRole: 'system', reason: 'Nobody answered in time', changedAt: now }],
          $slice: -LIMITS.statusHistory,
        },
      },
      $inc: { __v: 1 },
    },
  );
  return result.modifiedCount;
}

// ===========================================================================
// Rules & helpers
// ===========================================================================

async function canSee(perspective: MembershipPerspective, actor: Actor, membership: IOrganizationMembership): Promise<boolean> {
  if (perspective === 'admin') return actor.isAdmin;
  if (perspective === 'doctor') return String(membership.doctorUserId) === actor.userId;
  return Boolean(await Organization.exists({ _id: membership.organizationId, ownerUserId: actor.userId }));
}

/** The organization the actor created (admins: any). Others' organizations are "not found". */
async function ownedOrganization(actor: Actor, organizationId: string): Promise<IOrganization> {
  const organization = await Organization.findOne({ _id: organizationId, ...(actor.isAdmin ? {} : { ownerUserId: actor.userId }) });
  if (!organization) throw new AppError('Organization not found', 404, ErrorCode.BAD_REQUEST);
  return organization;
}

/** One open link per doctor + organization; point the caller at the existing one. */
async function assertNoOpenLink(organizationId: string, doctorId: string, startingSide: 'doctor' | 'organization'): Promise<void> {
  await expireLapsedMemberships({ organizationId, doctorId });
  const open = await OrganizationMembership.findOne({ organizationId, doctorId, isOpen: true }).select('status initiatedBy').lean();
  if (!open) return;
  let message = 'A request or invitation is already pending between this doctor and organization';
  if (open.status === 'active') message = 'The doctor is already a member of this organization';
  else if (open.initiatedBy !== startingSide) {
    message = startingSide === 'doctor'
      ? 'This organization has already invited you; accept the invitation instead'
      : 'This doctor has already asked to join; accept their request instead';
  }
  const error = new AppError(message, 409, ErrorCode.DUPLICATE_ENTRY);
  error.details = { membershipId: String(open._id), status: open.status, initiatedBy: open.initiatedBy };
  throw error;
}

function assertPending(membership: IOrganizationMembership, initiatedBy: 'doctor' | 'organization', wrongSideMessage: string): void {
  if (membership.status === 'expired') {
    throw new AppError('This request has expired; send a new one', 410, ErrorCode.BAD_REQUEST);
  }
  if (membership.status !== 'pending') {
    throw new AppError(`This is already ${membership.status}`, 409, ErrorCode.BOOKING_CONFLICT);
  }
  if (membership.initiatedBy !== initiatedBy) throw new AppError(wrongSideMessage, 400, ErrorCode.BAD_REQUEST);
}

/** The location must be the doctor's, and not already linked to a different organization. */
function assertPracticeLocation(locations: readonly unknown[], practiceLocationId: string | undefined, organizationId: string): void {
  if (!practiceLocationId) return;
  const location = locations.find((l) => String((l as { _id?: unknown })._id) === practiceLocationId) as { organizationId?: unknown } | undefined;
  if (!location) throw new AppError("practiceLocationId is not one of the doctor's practice locations", 400, ErrorCode.BAD_REQUEST);
  if (location.organizationId && String(location.organizationId) !== organizationId) {
    throw new AppError('That practice location is already linked to another organization', 400, ErrorCode.BAD_REQUEST);
  }
}

function activate(membership: IOrganizationMembership, now: Date, userId: string, message?: string): void {
  membership.status = 'active';
  membership.joinedAt = now;
  membership.respondedAt = now;
  membership.set('respondedByUserId', userId);
  if (message) membership.responseMessage = message;
  membership.set('expiresAt', undefined);
}

function record(
  membership: IOrganizationMembership,
  from: MembershipStatusChange['from'],
  to: MembershipStatusChange['to'],
  role: MembershipStatusChange['changedByRole'] | 'organization',
  userId: string,
  now: Date,
  reason?: string,
): void {
  if (membership.statusHistory.length >= LIMITS.statusHistory) membership.statusHistory.shift();
  membership.statusHistory.push({ from, to, changedByRole: role as MembershipStatusChange['changedByRole'], changedByUserId: new mongoose.Types.ObjectId(userId), ...(reason ? { reason } : {}), changedAt: now });
}

async function create(fields: Record<string, unknown>): Promise<IOrganizationMembership> {
  try {
    return await OrganizationMembership.create(fields);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      // Lost a race with a parallel request / invitation for the same pair.
      throw new AppError('A request or invitation is already pending between this doctor and organization', 409, ErrorCode.DUPLICATE_ENTRY);
    }
    throw error;
  }
}

async function save(membership: IOrganizationMembership): Promise<void> {
  try {
    await membership.save();
  } catch (error) {
    if (error instanceof mongoose.Error.VersionError) {
      throw new AppError('This membership was changed by someone else. Reload it and try again.', 409, ErrorCode.BOOKING_CONFLICT);
    }
    throw error;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
