import type { IOrganizationMembership } from './organizationMembership.model.js';
import type { MembershipPerspective } from './organizationMembership.service.js';

type Populated = { _id?: unknown } & Record<string, any>;

function refOf(value: unknown, pick: (doc: Populated) => Record<string, unknown>) {
  const doc = value as Populated | null;
  return doc && typeof doc === 'object' && doc._id ? { id: String(doc._id), ...pick(doc) } : { id: String(value) };
}

const organizationOf = (value: unknown) =>
  refOf(value, (o) => ({ name: o.name, organizationCode: o.organizationCode, type: o.type, city: o.address?.city, status: o.status }));

const doctorOf = (value: unknown) =>
  refOf(value, (d) => ({
    name: ['Dr.', d.firstName, d.lastName].filter(Boolean).join(' '),
    doctorCode: d.doctorCode,
    primarySpecialization: d.primarySpecialization,
    verificationStatus: d.verificationStatus,
  }));

/** What the caller can do next. */
function actionsFor(membership: IOrganizationMembership, perspective: MembershipPerspective) {
  const pending = membership.status === 'pending';
  const active = membership.status === 'active';
  const doctorSide = perspective === 'doctor';
  const theirMove = doctorSide ? membership.initiatedBy === 'organization' : membership.initiatedBy === 'doctor';
  return {
    canAccept: pending && theirMove && perspective !== 'admin',
    canReject: pending && theirMove && perspective !== 'admin',
    canWithdraw: pending && !theirMove && perspective !== 'admin',
    canLeave: active && doctorSide,
    canRemove: active && !doctorSide,
    canEdit: (pending || active) && !doctorSide,
  };
}

export function toMembershipResponse(membership: IOrganizationMembership, perspective: MembershipPerspective) {
  const plain = JSON.parse(JSON.stringify(membership.toObject())) as Record<string, unknown>;
  delete plain.__v;
  return {
    ...plain,
    id: String(membership._id),
    organizationId: organizationOf(membership.organizationId).id,
    doctorId: doctorOf(membership.doctorId).id,
    organization: organizationOf(membership.organizationId),
    doctor: doctorOf(membership.doctorId),
    actions: actionsFor(membership, perspective),
  };
}

export function toMembershipSummary(membership: IOrganizationMembership, perspective: MembershipPerspective) {
  return {
    id: String(membership._id),
    status: membership.status,
    initiatedBy: membership.initiatedBy,
    organization: organizationOf(membership.organizationId),
    doctor: doctorOf(membership.doctorId),
    designation: membership.designation ?? null,
    department: membership.department ?? null,
    employmentType: membership.employmentType ?? null,
    isFeatured: membership.isFeatured,
    message: membership.message ?? null,
    expiresAt: membership.status === 'pending' ? membership.expiresAt ?? null : null,
    joinedAt: membership.joinedAt ?? null,
    endedAt: membership.endedAt ?? null,
    actions: actionsFor(membership, perspective),
    updatedAt: membership.updatedAt,
  };
}

export function toDoctorLookupResult(doctor: Record<string, any>, link?: { id: string; status: string; initiatedBy: string }) {
  return {
    id: String(doctor._id),
    name: ['Dr.', doctor.firstName, doctor.lastName].filter(Boolean).join(' '),
    doctorCode: doctor.doctorCode,
    primarySpecialization: doctor.primarySpecialization,
    additionalSpecializations: doctor.additionalSpecializations ?? [],
    yearsOfExperience: doctor.practiceStartYear ? Math.max(new Date().getFullYear() - doctor.practiceStartYear, 0) : null,
    city: doctor.address?.city ?? null,
    verificationStatus: doctor.verificationStatus,
    averageRating: doctor.ratingSummary?.averageRating ?? 0,
    /** Existing pending / active link with the organization asked about, if any. */
    membership: link ?? null,
  };
}
