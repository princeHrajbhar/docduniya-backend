import { z } from 'zod';
import { EMPLOYMENT_TYPES } from '../doctor-profile/doctorProfile.model.js';
import { INITIATORS, MEMBERSHIP_STATUSES } from './organizationMembership.model.js';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');
const text = (max: number) => z.string().trim().min(1, 'Cannot be empty').max(max);
/** Endpoints whose body is optional accept an empty request. */
const optionalBody = <T extends z.ZodType>(schema: T) => z.preprocess((value) => value ?? {}, schema);

/** The doctor's role at the organization. */
const roleFields = {
  designation: text(200).optional(),
  /** Name of one of the organization's departments. */
  department: text(200).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
};

/** POST /doctor/requests : a doctor asks to join an organization. */
export const joinRequestSchema = z
  .object({
    organizationId: objectId,
    message: text(1000).optional(),
    /** The doctor's practice-location entry for this organization (its schedule lives there). */
    practiceLocationId: objectId.optional(),
    ...roleFields,
  })
  .strict();

/** POST /organization/invitations : an organization invites a doctor. */
export const invitationSchema = z
  .object({
    organizationId: objectId,
    /** The doctor's profile id (DoctorProfile._id). */
    doctorId: objectId,
    message: text(1000).optional(),
    isFeatured: z.boolean().optional(),
    ...roleFields,
  })
  .strict();

/** POST /doctor/:id/accept : the doctor accepts an invitation. */
export const doctorAcceptSchema = optionalBody(
  z.object({ practiceLocationId: objectId.optional(), message: text(1000).optional() }).strict(),
);

/** POST /organization/:id/accept : the organization accepts a join request. */
export const organizationAcceptSchema = optionalBody(z.object({ message: text(1000).optional(), ...roleFields }).strict());

/** reject / withdraw */
export const respondSchema = optionalBody(z.object({ message: text(1000).optional() }).strict());

/** leave / remove */
export const endSchema = optionalBody(z.object({ reason: text(1000).optional() }).strict());

/** PATCH /organization/:id : the doctor's role at the organization; `null` clears. */
export const membershipUpdateSchema = z
  .object({
    designation: text(200).nullable().optional(),
    department: text(200).nullable().optional(),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable().optional(),
    isFeatured: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

export const membershipIdParamSchema = z.object({ id: objectId });

export const membershipListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z
      .string()
      .trim()
      .transform((value) => value.split(',').map((s) => s.trim()).filter(Boolean))
      .pipe(z.array(z.enum(MEMBERSHIP_STATUSES)).min(1))
      .optional(),
    initiatedBy: z.enum(INITIATORS).optional(),
    organizationId: objectId.optional(),
    doctorId: objectId.optional(),
  })
  .strict();

/** GET /organization/doctors : find doctors to invite. */
export const doctorLookupSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(20).default(10),
    search: z.string().trim().max(100).optional(),
    specialization: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    /** Show each doctor's current link (pending / active) with this organization. */
    organizationId: objectId.optional(),
  })
  .strict();

export type JoinRequestInput = z.infer<typeof joinRequestSchema>;
export type InvitationInput = z.infer<typeof invitationSchema>;
export type DoctorAcceptInput = z.infer<typeof doctorAcceptSchema>;
export type OrganizationAcceptInput = z.infer<typeof organizationAcceptSchema>;
export type RespondInput = z.infer<typeof respondSchema>;
export type EndInput = z.infer<typeof endSchema>;
export type MembershipUpdateInput = z.infer<typeof membershipUpdateSchema>;
export type MembershipListQuery = z.infer<typeof membershipListSchema>;
export type DoctorLookupQuery = z.infer<typeof doctorLookupSchema>;
