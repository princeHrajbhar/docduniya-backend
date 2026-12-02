import { z } from 'zod';
import { DAYS_OF_WEEK, VERIFICATION_STATUSES } from '../doctor-profile/doctorProfile.model.js';
import {
  ACCREDITATION_BODIES,
  LIMITS,
  ORGANIZATION_STATUSES,
  ORGANIZATION_TYPES,
  OWNERSHIP_TYPES,
} from './organization.model.js';
import { ORGANIZATION_ASSET_SLOTS, type OrganizationAssetSlot } from './organization.types.js';

// ---------------------------------------------------------------------------
// Primitive field builders
// ---------------------------------------------------------------------------

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');

/** Optional `_id` on list entries, so clients can send back what GET returned. */
const entryId = { _id: objectId.optional() };

const text = (max: number) => z.string().trim().min(1, 'Cannot be empty').max(max);

const email = z.string().trim().toLowerCase().email('Invalid email format').max(254);

const url = z.string().trim().url('Invalid URL').max(500);

/** Accepts "+91 98765-43210", "(022) 1234 5678" etc. and stores digits with an optional leading +. */
const phone = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s\-().]/g, ''))
  .pipe(z.string().regex(/^\+?[1-9]\d{6,14}$/, 'Invalid phone number (7-15 digits, optional leading +)'));

const date = z.coerce.date({ error: 'Invalid date' });

const pastOrToday = date.refine((value) => value.getTime() <= Date.now(), 'Date cannot be in the future');

const time = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in 24-hour HH:mm format');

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

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(150)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug may only contain lowercase letters, digits and single hyphens');

const list = <T extends z.ZodType>(item: T, max: number) =>
  z.array(item).max(max, `At most ${max} entries are allowed`);

const uniqueList = <T extends z.ZodType>(item: T, max: number) =>
  list(item, max).refine(
    (values) => new Set(values.map((v) => JSON.stringify(v).toLowerCase())).size === values.length,
    'Duplicate values are not allowed',
  );

// ---------------------------------------------------------------------------
// Nested objects
// ---------------------------------------------------------------------------

const addressSchema = z
  .object({
    line1: text(200),
    line2: text(200).optional(),
    landmark: text(200).optional(),
    city: text(100),
    district: text(100).optional(),
    state: text(100),
    postalCode: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{2,9}$/, 'Invalid postal code'),
    country: text(100),
  })
  .strict();

const geoPointSchema = z
  .object({
    type: z.literal('Point').default('Point'),
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)], {
      error: 'Coordinates must be [longitude, latitude]',
    }),
  })
  .strict();

const departmentSchema = z
  .object({ ...entryId, name: text(200), description: text(1000).optional(), floor: text(50).optional(), phone: phone.optional() })
  .strict();

const operatingHoursSchema = z
  .object({ ...entryId, dayOfWeek: z.enum(DAYS_OF_WEEK), openTime: time, closeTime: time })
  .strict()
  .refine((slot) => slot.openTime < slot.closeTime, { path: ['closeTime'], message: 'Closing time must be after opening time' });

const accreditationSchema = z
  .object({
    ...entryId,
    body: z.enum(ACCREDITATION_BODIES),
    name: text(200).optional(),
    certificateNumber: text(100).optional(),
    validFrom: date.optional(),
    validUntil: date.optional(),
  })
  .strict()
  .refine((a) => !a.validFrom || !a.validUntil || a.validUntil >= a.validFrom, {
    path: ['validUntil'],
    message: 'Accreditation cannot end before it starts',
  });

/** The certificate is uploaded separately (PUT /files/registration-certificate). */
const registrationSchema = z
  .object({
    establishmentRegistrationNumber: z.string().trim().toUpperCase().min(2).max(100).optional(),
    registrationAuthority: text(200).optional(),
    registeredOn: pastOrToday.optional(),
    validUntil: date.optional(),
    gstNumber: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/, 'Invalid GST number')
      .optional(),
    panNumber: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN must look like ABCDE1234F').optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Organization field groups
// ---------------------------------------------------------------------------

/** Fields that must be present when an organization is created. */
const requiredFields = {
  name: text(200),
  type: z.enum(ORGANIZATION_TYPES),
  phone,
  address: addressSchema,
};

/** Every other field the owner fills in. */
const optionalFields = {
  slug,

  // Identity
  ownershipType: z.enum(OWNERSHIP_TYPES),
  tagline: text(200),
  description: text(5000),
  establishedYear: z
    .number()
    .int()
    .min(1800)
    .refine((year) => year <= new Date().getFullYear(), 'Established year cannot be in the future'),

  // Contact
  alternatePhone: phone,
  emergencyPhone: phone,
  email,
  website: url,

  // Where patients go
  location: geoPointSchema,
  directions: text(1000),

  // What it offers
  specialties: uniqueList(text(200), LIMITS.specialties),
  services: uniqueList(text(200), LIMITS.services),
  facilities: uniqueList(text(100), LIMITS.facilities),
  departments: list(departmentSchema, LIMITS.departments).refine(
    (entries) => new Set(entries.map((d) => d.name.toLowerCase())).size === entries.length,
    'Department names must be unique',
  ),
  languagesSpoken: uniqueList(text(50), LIMITS.languages),
  bedCount: z.number().int().min(0).max(100_000),
  icuBedCount: z.number().int().min(0).max(100_000),

  // When it is open
  timezone,
  operatingHours: list(operatingHoursSchema, LIMITS.operatingHours),
  isOpen24x7: z.boolean(),
  hasEmergencyServices: z.boolean(),

  // Legal
  registration: registrationSchema,
  accreditations: list(accreditationSchema, LIMITS.accreditations),

  // Doctors & visibility
  isAcceptingJoinRequests: z.boolean(),
  /** Can only be turned on once the organization is active and verified. */
  isListed: z.boolean(),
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

const notEmpty = (value: Record<string, unknown>) => Object.keys(value).length > 0;

const bedsConsistent = (value: { bedCount?: number | null; icuBedCount?: number | null }) =>
  value.bedCount == null || value.icuBedCount == null || value.icuBedCount <= value.bedCount;

const bedsRule = { path: ['icuBedCount'], message: 'ICU beds cannot exceed total beds' };

// ---------------------------------------------------------------------------
// Request schemas: organization
// ---------------------------------------------------------------------------

/** POST /mine: a doctor creates an organization they own. */
export const createOrganizationSchema = z
  .object({ ...requiredFields, ...allOptional(optionalFields) })
  .strict()
  .refine(bedsConsistent, bedsRule);

/** PATCH /mine/:id and /admin/:id: only the fields sent change. */
export const updateOrganizationSchema = z
  .object({ ...allOptional(requiredFields), ...allClearable(optionalFields) })
  .strict()
  .refine(notEmpty, 'At least one field is required')
  .refine(bedsConsistent, bedsRule);

/** POST /admin: an admin creates an organization owned by an existing doctor. */
export const adminCreateOrganizationSchema = z
  .object({ ownerUserId: objectId, ...requiredFields, ...allOptional(optionalFields) })
  .strict()
  .refine(bedsConsistent, bedsRule);

// ---------------------------------------------------------------------------
// Request schemas: admin workflow
// ---------------------------------------------------------------------------

export const verificationDecisionSchema = z
  .object({
    status: z.enum(VERIFICATION_STATUSES),
    notes: text(2000).optional(),
  })
  .strict()
  .refine((value) => value.status !== 'rejected' || Boolean(value.notes), {
    path: ['notes'],
    message: 'Notes are required when rejecting',
  });

export const statusChangeSchema = z
  .object({
    status: z.enum(ORGANIZATION_STATUSES),
    reason: text(1000).optional(),
  })
  .strict()
  .refine((value) => value.status === 'active' || Boolean(value.reason), {
    path: ['reason'],
    message: 'A reason is required when deactivating or suspending an organization',
  });

// ---------------------------------------------------------------------------
// Request schemas: route params & list queries
// ---------------------------------------------------------------------------

export const organizationIdParamSchema = z.object({ id: objectId });

export const assetSlotParamSchema = z.object({
  id: objectId,
  slot: z.enum(Object.keys(ORGANIZATION_ASSET_SLOTS) as [OrganizationAssetSlot, ...OrganizationAssetSlot[]]),
});

export const accreditationParamSchema = z.object({ id: objectId, itemId: objectId });

export const photoParamSchema = z.object({ id: objectId, photoIndex: z.coerce.number().int().min(0).optional() });

const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/** GET /admin */
export const adminOrganizationListSchema = z
  .object({
    page,
    limit,
    search: z.string().trim().max(100).optional(),
    city: z.string().trim().max(100).optional(),
    type: z.enum(ORGANIZATION_TYPES).optional(),
    status: z.enum(ORGANIZATION_STATUSES).optional(),
    verificationStatus: z.enum(VERIFICATION_STATUSES).optional(),
    isListed: booleanQuery.optional(),
    ownerUserId: objectId.optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'name', 'organizationCode', 'activeDoctors', 'submittedForVerificationAt']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

/** GET / : doctors look for organizations to join (only verified, listed ones). */
export const browseOrganizationsSchema = z
  .object({
    page,
    limit,
    /** Full-text search over name, specialties, services and city. */
    search: z.string().trim().min(2).max(100).optional(),
    city: z.string().trim().max(100).optional(),
    type: z.enum(ORGANIZATION_TYPES).optional(),
    specialty: z.string().trim().max(200).optional(),
    hasEmergencyServices: booleanQuery.optional(),
    isOpen24x7: booleanQuery.optional(),
    acceptingJoinRequests: booleanQuery.optional(),
    /** Near me: lng + lat (+ radiusKm, default 10). */
    lng: z.coerce.number().min(-180).max(180).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    radiusKm: z.coerce.number().min(0.1).max(200).default(10),
  })
  .strict()
  .refine((q) => (q.lng === undefined) === (q.lat === undefined), {
    path: ['lat'],
    message: 'Send both lng and lat to search near a place',
  });

export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;
export type AdminCreateOrganizationInput = z.infer<typeof adminCreateOrganizationSchema>;
export type AdminOrganizationListQuery = z.infer<typeof adminOrganizationListSchema>;
export type BrowseOrganizationsQuery = z.infer<typeof browseOrganizationsSchema>;
export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;
export type StatusChange = z.infer<typeof statusChangeSchema>;
