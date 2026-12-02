import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { EMPLOYMENT_TYPES } from '../doctor-profile/doctorProfile.model.js';

/**
 * A doctor's relationship with an organization, from the first request/invitation
 * to leaving. A doctor becomes a member only when BOTH sides have accepted:
 *
 *   Doctor requests to join     -> created with doctorAcceptedAt
 *                               -> organization accepts -> organizationAcceptedAt -> active
 *   Organization invites doctor -> created with organizationAcceptedAt
 *                               -> doctor accepts       -> doctorAcceptedAt       -> active
 *
 * Many doctors can belong to one organization and one doctor to many organizations.
 */

// ---------------------------------------------------------------------------
// Allowed values
// ---------------------------------------------------------------------------

/** Who started it: a doctor's join request, or an organization's invitation. */
export const INITIATORS = ['doctor', 'organization'] as const;

/**
 * pending:   waiting for the other side to accept
 * active:    both sides accepted; the doctor is a member
 * rejected:  the other side declined
 * withdrawn: the initiator cancelled before it was answered
 * expired:   nobody answered in time
 * left:      the doctor left the organization
 * removed:   the organization (or a platform admin) removed the doctor
 */
export const MEMBERSHIP_STATUSES = ['pending', 'active', 'rejected', 'withdrawn', 'expired', 'left', 'removed'] as const;

/** Statuses that block a new request/invitation for the same doctor and organization. */
export const OPEN_STATUSES = ['pending', 'active'] as const;

export const ACTOR_ROLES = ['doctor', 'organization', 'admin', 'system'] as const;

export const LIMITS = { statusHistory: 30 } as const;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface MembershipStatusChange {
  from?: Values<typeof MEMBERSHIP_STATUSES>;
  to: Values<typeof MEMBERSHIP_STATUSES>;
  changedByRole: Values<typeof ACTOR_ROLES>;
  changedByUserId?: Types.ObjectId;
  reason?: string;
  changedAt: Date;
}

export interface IOrganizationMembership extends Document {
  organizationId: Types.ObjectId;
  doctorId: Types.ObjectId;
  doctorUserId: Types.ObjectId;

  // Request / invitation
  initiatedBy: Values<typeof INITIATORS>;
  initiatedByUserId: Types.ObjectId;
  /** Note from the side that started it ("I'd like to consult on Saturdays", "Join our cardiology team"). */
  message?: string;
  expiresAt?: Date;

  // Both-side acceptance
  doctorAcceptedAt?: Date;
  organizationAcceptedAt?: Date;
  /** Organization owner/manager who accepted or sent the invitation. */
  organizationAcceptedBy?: Types.ObjectId;

  // Rejection / withdrawal
  respondedAt?: Date;
  respondedByUserId?: Types.ObjectId;
  responseMessage?: string;

  // Role at the organization
  designation?: string;
  /** Name of a department listed on the organization. */
  department?: string;
  employmentType?: Values<typeof EMPLOYMENT_TYPES>;
  /** The doctor's practice-location entry for this organization (schedule lives there). */
  practiceLocationId?: Types.ObjectId;
  /** Shown first among the organization's doctors. */
  isFeatured: boolean;

  // Lifecycle
  status: Values<typeof MEMBERSHIP_STATUSES>;
  /** Derived: true while pending or active (only one open link per doctor + organization). */
  isOpen: boolean;
  joinedAt?: Date;
  endedAt?: Date;
  endedByRole?: Values<typeof ACTOR_ROLES>;
  endedByUserId?: Types.ObjectId;
  endReason?: string;
  statusHistory: MembershipStatusChange[];

  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const str = (maxlength: number) => ({ type: String, trim: true, maxlength });

const statusChangeSchema = new Schema<MembershipStatusChange>(
  {
    from: { type: String, enum: MEMBERSHIP_STATUSES as unknown as string[] },
    to: { type: String, enum: MEMBERSHIP_STATUSES as unknown as string[], required: true },
    changedByRole: { type: String, enum: ACTOR_ROLES as unknown as string[], required: true },
    changedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reason: str(1000),
    changedAt: { type: Date, required: true },
  },
  { _id: true },
);

const OrganizationMembershipSchema = new Schema<IOrganizationMembership>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: 'DoctorProfile', required: true },
    doctorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    // Request / invitation
    initiatedBy: { type: String, enum: INITIATORS as unknown as string[], required: true },
    initiatedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    message: str(1000),
    expiresAt: Date,

    // Both-side acceptance
    doctorAcceptedAt: Date,
    organizationAcceptedAt: Date,
    organizationAcceptedBy: { type: Schema.Types.ObjectId, ref: 'User' },

    // Rejection / withdrawal
    respondedAt: Date,
    respondedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    responseMessage: str(1000),

    // Role at the organization
    designation: str(200),
    department: str(200),
    employmentType: { type: String, enum: EMPLOYMENT_TYPES as unknown as string[] },
    practiceLocationId: { type: Schema.Types.ObjectId },
    isFeatured: { type: Boolean, default: false },

    // Lifecycle
    status: { type: String, enum: MEMBERSHIP_STATUSES as unknown as string[], default: 'pending' },
    isOpen: { type: Boolean, default: true },
    joinedAt: Date,
    endedAt: Date,
    endedByRole: { type: String, enum: ACTOR_ROLES as unknown as string[] },
    endedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    endReason: str(1000),
    statusHistory: {
      type: [statusChangeSchema],
      default: [],
      validate: {
        validator: (value: unknown[]) => value.length <= LIMITS.statusHistory,
        message: `At most ${LIMITS.statusHistory} entries are allowed`,
      },
    },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Rules: the handshake must be consistent with the status
// ---------------------------------------------------------------------------

OrganizationMembershipSchema.pre('validate', function () {
  this.isOpen = (OPEN_STATUSES as readonly string[]).includes(this.status);

  // The side that started it has accepted by definition.
  if (this.initiatedBy === 'doctor' && !this.doctorAcceptedAt) {
    this.invalidate('doctorAcceptedAt', 'A join request is accepted by the doctor who sent it');
  }
  if (this.initiatedBy === 'organization' && !this.organizationAcceptedAt) {
    this.invalidate('organizationAcceptedAt', 'An invitation is accepted by the organization that sent it');
  }
  if (this.organizationAcceptedAt && !this.organizationAcceptedBy) {
    this.invalidate('organizationAcceptedBy', 'Record which organization manager accepted or invited');
  }

  const bothAccepted = Boolean(this.doctorAcceptedAt && this.organizationAcceptedAt);
  if (this.status === 'pending' && bothAccepted) {
    this.invalidate('status', 'Both sides accepted, so the membership must be active');
  }
  if (this.status === 'active') {
    if (!bothAccepted) this.invalidate('status', 'A membership is active only after both the doctor and the organization accept');
    if (!this.joinedAt) this.invalidate('joinedAt', 'Joining date is required for an active membership');
  }
  if (['rejected', 'withdrawn'].includes(this.status) && !this.respondedAt) {
    this.invalidate('respondedAt', `Response time is required when a membership is ${this.status}`);
  }
  if (['left', 'removed'].includes(this.status)) {
    if (!this.joinedAt) this.invalidate('joinedAt', 'Only a doctor who joined can leave or be removed');
    if (!this.endedAt) this.invalidate('endedAt', 'End date is required');
    if (this.status === 'left' && this.endedByRole !== 'doctor') {
      this.invalidate('endedByRole', 'Only the doctor can leave');
    }
    if (this.status === 'removed' && !['organization', 'admin'].includes(this.endedByRole ?? '')) {
      this.invalidate('endedByRole', 'Only the organization or a platform admin can remove a doctor');
    }
  }
  if (this.joinedAt && this.endedAt && this.endedAt < this.joinedAt) {
    this.invalidate('endedAt', 'End date cannot be before the joining date');
  }
});

// Keep `isOpen` correct when the status is changed with updateOne / findOneAndUpdate
// (those skip the validate hook above); a stale `isOpen` would block re-requests.
OrganizationMembershipSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], function () {
  const update = this.getUpdate() as Record<string, any> | null;
  if (!update || Array.isArray(update)) return;
  const status = update.$set?.status ?? update.status;
  if (typeof status === 'string') this.set('isOpen', (OPEN_STATUSES as readonly string[]).includes(status));
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

// Only one open (pending or active) link between a doctor and an organization.
OrganizationMembershipSchema.index(
  { organizationId: 1, doctorId: 1 },
  { unique: true, partialFilterExpression: { isOpen: true } },
);
// Organization: its doctors, its pending requests / sent invitations.
OrganizationMembershipSchema.index({ organizationId: 1, status: 1, initiatedBy: 1, createdAt: -1 });
OrganizationMembershipSchema.index({ organizationId: 1, status: 1, isFeatured: -1, joinedAt: 1 });
// Doctor: their organizations, their sent requests / received invitations.
OrganizationMembershipSchema.index({ doctorId: 1, status: 1, initiatedBy: 1, createdAt: -1 });
OrganizationMembershipSchema.index({ doctorUserId: 1, status: 1 });
// Background job: expire unanswered requests/invitations.
OrganizationMembershipSchema.index({ status: 1, expiresAt: 1 });

export const OrganizationMembership: Model<IOrganizationMembership> =
  mongoose.models.OrganizationMembership ||
  mongoose.model<IOrganizationMembership>('OrganizationMembership', OrganizationMembershipSchema);
