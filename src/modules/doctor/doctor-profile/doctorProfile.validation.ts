import { z } from 'zod';
import {
  BANK_ACCOUNT_TYPES,
  CONSULTATION_MODES,
  CONTACT_METHODS,
  CURRENCIES,
  DAYS_OF_WEEK,
  DOCTOR_STATUSES,
  EMPLOYMENT_TYPES,
  GENDERS,
  IDENTITY_DOCUMENT_TYPES,
  LIMITS,
  PATIENT_AGE_GROUPS,
  PAYMENT_METHODS,
  PRACTICE_LOCATION_TYPES,
  QUALIFICATION_LEVELS,
  REGISTRATION_TYPES,
  SALUTATIONS,
  SYSTEMS_OF_MEDICINE,
  VERIFICATION_STATUSES,
} from './doctorProfile.model.js';
import { ITEM_DOCUMENT_SECTIONS, PROFILE_ASSET_SLOTS, VERIFIABLE_SECTIONS } from './doctorProfile.types.js';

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

const currentYear = () => new Date().getFullYear();

const pastYear = z
  .number()
  .int()
  .min(1900)
  .refine((value) => value <= currentYear(), 'Year cannot be in the future');

const MIN_DOCTOR_AGE = 18;

const dateOfBirth = pastOrToday.refine((value) => {
  const latest = new Date();
  latest.setFullYear(latest.getFullYear() - MIN_DOCTOR_AGE);
  return value <= latest;
}, `A doctor must be at least ${MIN_DOCTOR_AGE} years old`);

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
  list(item, max).refine((values) => new Set(values.map((v) => JSON.stringify(v))).size === values.length, 'Duplicate values are not allowed');

const singlePrimary = <T extends { isPrimary?: boolean }>(entries: T[], label: string, ctx: z.RefinementCtx) => {
  if (entries.filter((entry) => entry.isPrimary).length > 1) {
    ctx.addIssue({ code: 'custom', message: `Only one ${label} can be marked as primary` });
  }
};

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

const socialLinkSchema = z.object({ ...entryId, platform: text(50), url }).strict();

const IDENTITY_NUMBER_RULES: Partial<Record<(typeof IDENTITY_DOCUMENT_TYPES)[number], [RegExp, string]>> = {
  aadhaar: [/^\d{12}$/, 'Aadhaar number must be 12 digits'],
  pan: [/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN must look like ABCDE1234F'],
  passport: [/^[A-Z0-9]{6,9}$/, 'Passport number must be 6-9 letters or digits'],
  voter_id: [/^[A-Z]{3}\d{7}$/, 'Voter ID must look like ABC1234567'],
};

const identityDocumentSchema = z
  .object({
    ...entryId,
    type: z.enum(IDENTITY_DOCUMENT_TYPES),
    number: z
      .string()
      .trim()
      .transform((value) => value.replace(/[\s-]/g, '').toUpperCase())
      .pipe(z.string().min(4, 'Document number is too short').max(50)),
    issuingAuthority: text(200).optional(),
    issuedOn: pastOrToday.optional(),
    expiresOn: date.optional(),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const rule = IDENTITY_NUMBER_RULES[doc.type];
    if (rule && !rule[0].test(doc.number)) ctx.addIssue({ code: 'custom', path: ['number'], message: rule[1] });
  });

const registrationSchema = z
  .object({
    ...entryId,
    council: text(200),
    registrationNumber: z.string().trim().toUpperCase().min(2).max(50),
    registrationType: z.enum(REGISTRATION_TYPES).default('permanent'),
    registrationYear: pastYear.optional(),
    issuedOn: pastOrToday.optional(),
    state: text(100).optional(),
    validUntil: date.optional(),
    isPrimary: z.boolean().default(false),
  })
  .strict();

const qualificationSchema = z
  .object({
    ...entryId,
    degree: text(100),
    level: z.enum(QUALIFICATION_LEVELS),
    specialization: text(200).optional(),
    institution: text(200),
    university: text(200).optional(),
    country: text(100).optional(),
    yearOfCompletion: pastYear,
  })
  .strict();

const workExperienceSchema = z
  .object({
    ...entryId,
    organization: text(200),
    designation: text(200),
    department: text(200).optional(),
    employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
    city: text(100).optional(),
    startDate: pastOrToday,
    endDate: pastOrToday.optional(),
    isCurrent: z.boolean().default(false),
    description: text(1000).optional(),
  })
  .strict();

const timeSlotSchema = z
  .object({
    ...entryId,
    dayOfWeek: z.enum(DAYS_OF_WEEK),
    startTime: time,
    endTime: time,
    consultationModes: z.array(z.enum(CONSULTATION_MODES)).min(1).default(['in_person']),
  })
  .strict();

const practiceLocationSchema = z
  .object({
    ...entryId,
    name: text(200),
    type: z.enum(PRACTICE_LOCATION_TYPES),
    address: addressSchema.optional(),
    location: geoPointSchema.optional(),
    phone: phone.optional(),
    email: email.optional(),
    designationAtLocation: text(200).optional(),
    establishmentRegistrationNumber: z.string().trim().toUpperCase().min(2).max(100).optional(),
    weeklySchedule: list(timeSlotSchema, LIMITS.weeklySlotsPerLocation).default([]),
    slotDurationMinutes: z.number().int().min(5).max(240).optional(),
    maxPatientsPerSlot: z.number().int().min(1).max(100).default(1),
    inPersonFee: z.number().min(0).optional(),
    paymentMethods: uniqueList(z.enum(PAYMENT_METHODS), PAYMENT_METHODS.length).default([]),
    amenities: list(text(100), LIMITS.amenities).default([]),
    isPrimary: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .strict();

const consultationFeeSchema = z
  .object({
    ...entryId,
    mode: z.enum(CONSULTATION_MODES),
    amount: z.number().min(0),
    currency: z.enum(CURRENCIES).default('INR'),
    followUpAmount: z.number().min(0).optional(),
    followUpValidityDays: z.number().int().min(0).max(365).optional(),
  })
  .strict();

const certificationSchema = z
  .object({
    ...entryId,
    name: text(200),
    issuer: text(200),
    credentialId: text(100).optional(),
    issuedOn: pastOrToday.optional(),
    expiresOn: date.optional(),
  })
  .strict();

const awardSchema = z
  .object({ ...entryId, title: text(200), issuer: text(200).optional(), year: pastYear.optional(), description: text(1000).optional() })
  .strict();

const membershipSchema = z
  .object({
    ...entryId,
    organization: text(200),
    membershipId: text(100).optional(),
    role: text(100).optional(),
    since: pastYear.optional(),
    validUntil: date.optional(),
  })
  .strict();

const publicationSchema = z
  .object({
    ...entryId,
    title: text(500),
    journal: text(200).optional(),
    publishedOn: pastOrToday.optional(),
    authors: text(1000).optional(),
    doi: text(200).optional(),
    url: url.optional(),
  })
  .strict();

const professionalIndemnitySchema = z
  .object({
    provider: text(200),
    policyNumber: text(100),
    coverageAmount: z.number().min(0).optional(),
    validFrom: date.optional(),
    validUntil: date.optional(),
  })
  .strict();

const payoutDetailsSchema = z
  .object({
    accountHolderName: text(200).optional(),
    bankName: text(200).optional(),
    branchName: text(200).optional(),
    /** Omit to keep the stored account number; it is never returned in full. */
    accountNumber: z.string().trim().regex(/^\d{9,18}$/, 'Account number must be 9-18 digits').optional(),
    accountType: z.enum(BANK_ACCOUNT_TYPES).optional(),
    ifscCode: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Invalid IFSC code').optional(),
    upiId: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{2,256}@[a-z]{2,64}$/, 'Invalid UPI ID').optional(),
    gstNumber: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/, 'Invalid GST number')
      .optional(),
  })
  .strict();

const communicationPreferencesSchema = z
  .object({
    email: z.boolean().optional(),
    sms: z.boolean().optional(),
    whatsapp: z.boolean().optional(),
    phoneCall: z.boolean().optional(),
  })
  .strict();

/** Doctors accept documents by sending `true`; the server records when. */
const agreementsSchema = z
  .object({
    acceptTerms: z.literal(true).optional(),
    acceptPrivacyPolicy: z.literal(true).optional(),
    acceptTelemedicineGuidelines: z.literal(true).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Profile field groups
// ---------------------------------------------------------------------------

/** Fields that must be present when a profile is created. */
const requiredFields = {
  firstName: text(100),
  gender: z.enum(GENDERS),
  phone,
  primarySpecialization: text(200),
};

/** Every other field the doctor fills in. */
const optionalFields = {
  slug,

  // Personal
  salutation: z.enum(SALUTATIONS),
  middleName: text(100),
  lastName: text(100),
  dateOfBirth,
  nationality: text(100),
  languagesSpoken: uniqueList(text(50), LIMITS.languages),
  headline: text(200),
  bio: text(3000),

  // Contact
  alternatePhone: phone,
  whatsappNumber: phone,
  email,
  address: addressSchema,
  website: url,
  socialLinks: list(socialLinkSchema, LIMITS.socialLinks),

  // Identity & professional IDs
  identityDocuments: list(identityDocumentSchema, LIMITS.identityDocuments).refine(
    (docs) => new Set(docs.map((doc) => doc.type)).size === docs.length,
    'Each identity document type can only be added once',
  ),
  hprId: z
    .string()
    .trim()
    .transform((value) => value.replace(/[\s-]/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z0-9]{8,20}$/, 'Invalid HPR ID')),
  registrations: list(registrationSchema, LIMITS.registrations).superRefine((entries, ctx) =>
    singlePrimary(entries, 'medical registration', ctx),
  ),

  // Education & expertise
  systemOfMedicine: z.enum(SYSTEMS_OF_MEDICINE),
  qualifications: list(qualificationSchema, LIMITS.qualifications),
  additionalSpecializations: uniqueList(text(200), LIMITS.specializations),
  servicesOffered: uniqueList(text(200), LIMITS.servicesOffered),
  conditionsTreated: uniqueList(text(200), LIMITS.conditionsTreated),
  patientAgeGroups: uniqueList(z.enum(PATIENT_AGE_GROUPS), PATIENT_AGE_GROUPS.length),

  // Experience
  practiceStartYear: pastYear,
  workExperience: list(workExperienceSchema, LIMITS.workExperience),

  // Practice & consultation
  timezone,
  practiceLocations: list(practiceLocationSchema, LIMITS.practiceLocations).superRefine((entries, ctx) =>
    singlePrimary(entries, 'practice location', ctx),
  ),
  consultationModes: uniqueList(z.enum(CONSULTATION_MODES), CONSULTATION_MODES.length).refine(
    (modes) => modes.length > 0,
    'At least one consultation mode is required',
  ),
  consultationFees: list(consultationFeeSchema, LIMITS.consultationFees),
  homeVisitRadiusKm: z.number().min(1).max(200),
  acceptedInsuranceProviders: uniqueList(text(200), LIMITS.acceptedInsuranceProviders),
  isAcceptingNewPatients: z.boolean(),
  availableForEmergency: z.boolean(),
  averageConsultationMinutes: z.number().int().min(5).max(240),

  // Recognition
  certifications: list(certificationSchema, LIMITS.certifications),
  awards: list(awardSchema, LIMITS.awards),
  memberships: list(membershipSchema, LIMITS.memberships),
  publications: list(publicationSchema, LIMITS.publications),

  // Compliance & payouts
  professionalIndemnity: professionalIndemnitySchema,
  payoutDetails: payoutDetailsSchema,

  // Preferences & visibility
  communicationPreferences: communicationPreferencesSchema,
  preferredContactMethod: z.enum(CONTACT_METHODS),
  isProfilePublic: z.boolean(),
};

/** Only the doctor can accept agreements; admins cannot do it on their behalf. */
const doctorOnlyFields = { agreements: agreementsSchema };

/** Only admins / super-admins can set these through the general update. */
const adminOnlyFields = { isFeatured: z.boolean() };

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

// ---------------------------------------------------------------------------
// Request schemas: profile
// ---------------------------------------------------------------------------

/** POST /me: a doctor creates their own profile. */
export const createDoctorProfileSchema = z
  .object({ ...requiredFields, ...allOptional(optionalFields), ...allOptional(doctorOnlyFields) })
  .strict();

/** PATCH /me: a doctor edits their own profile. Only the fields sent change. */
export const updateDoctorProfileSchema = z
  .object({ ...allOptional(requiredFields), ...allClearable(optionalFields), ...allOptional(doctorOnlyFields) })
  .strict()
  .refine(notEmpty, 'At least one field is required');

/** POST /admin: an admin creates a profile for an existing doctor account. */
export const adminCreateDoctorProfileSchema = z
  .object({ userId: objectId, ...requiredFields, ...allOptional(optionalFields), ...allOptional(adminOnlyFields) })
  .strict();

/** PATCH /admin/:id: an admin edits any profile. */
export const adminUpdateDoctorProfileSchema = z
  .object({ ...allOptional(requiredFields), ...allClearable(optionalFields), ...allOptional(adminOnlyFields) })
  .strict()
  .refine(notEmpty, 'At least one field is required');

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

export const itemVerificationSchema = z.object({ status: z.enum(VERIFICATION_STATUSES) }).strict();

export const statusChangeSchema = z
  .object({
    status: z.enum(DOCTOR_STATUSES),
    reason: text(1000).optional(),
  })
  .strict()
  .refine((value) => value.status === 'active' || Boolean(value.reason), {
    path: ['reason'],
    message: 'A reason is required when deactivating or suspending a doctor',
  });

// ---------------------------------------------------------------------------
// Request schemas: route params & list query
// ---------------------------------------------------------------------------

export const profileIdParamSchema = z.object({ id: objectId });

export const assetSlotParamSchema = z.object({
  id: objectId.optional(),
  slot: z.enum(Object.keys(PROFILE_ASSET_SLOTS) as [keyof typeof PROFILE_ASSET_SLOTS, ...Array<keyof typeof PROFILE_ASSET_SLOTS>]),
});

export const itemDocumentParamSchema = z.object({
  id: objectId.optional(),
  section: z.enum(Object.keys(ITEM_DOCUMENT_SECTIONS) as [keyof typeof ITEM_DOCUMENT_SECTIONS, ...Array<keyof typeof ITEM_DOCUMENT_SECTIONS>]),
  itemId: objectId,
});

export const locationPhotoParamSchema = z.object({
  id: objectId.optional(),
  itemId: objectId,
  photoIndex: z.coerce.number().int().min(0).optional(),
});

export const itemVerificationParamSchema = z.object({
  id: objectId,
  section: z.enum(Object.keys(VERIFIABLE_SECTIONS) as [keyof typeof VERIFIABLE_SECTIONS, ...Array<keyof typeof VERIFIABLE_SECTIONS>]),
  itemId: objectId,
});

export const doctorProfileListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
    specialization: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    systemOfMedicine: z.enum(SYSTEMS_OF_MEDICINE).optional(),
    consultationMode: z.enum(CONSULTATION_MODES).optional(),
    verificationStatus: z.enum(VERIFICATION_STATUSES).optional(),
    status: z.enum(DOCTOR_STATUSES).optional(),
    isProfilePublic: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    isFeatured: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    sortBy: z
      .enum(['createdAt', 'updatedAt', 'firstName', 'practiceStartYear', 'doctorCode', 'averageRating', 'totalReviews'])
      .default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export type CreateDoctorProfileInput = z.infer<typeof createDoctorProfileSchema>;
export type UpdateDoctorProfileInput = z.infer<typeof updateDoctorProfileSchema>;
export type AdminCreateDoctorProfileInput = z.infer<typeof adminCreateDoctorProfileSchema>;
export type AdminUpdateDoctorProfileInput = z.infer<typeof adminUpdateDoctorProfileSchema>;
export type DoctorProfileChanges = UpdateDoctorProfileInput | AdminUpdateDoctorProfileInput;
export type DoctorProfileListQuery = z.infer<typeof doctorProfileListSchema>;
export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;
export type StatusChange = z.infer<typeof statusChangeSchema>;
