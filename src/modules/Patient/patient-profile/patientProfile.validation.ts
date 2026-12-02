import { z } from 'zod';
import {
  ACTIVITY_LEVELS,
  ALCOHOL_CONSUMPTION_LEVELS,
  ALLERGY_SEVERITIES,
  ALLERGY_TYPES,
  BLOOD_GROUPS,
  CONDITION_STATUSES,
  CONTACT_METHODS,
  DIET_PREFERENCES,
  EDUCATION_LEVELS,
  FAMILY_RELATIONS,
  GENDERS,
  IDENTITY_DOCUMENT_TYPES,
  INSURANCE_COVERAGE_TYPES,
  LIMITS,
  MARITAL_STATUSES,
  MEDICATION_ROUTES,
  PATIENT_STATUSES,
  POLICY_HOLDER_RELATIONS,
  PREGNANCY_STATUSES,
  SALUTATIONS,
  SMOKING_STATUSES,
  TOBACCO_USE_LEVELS,
} from './patientProfile.model.js';

// ---------------------------------------------------------------------------
// Primitive field builders
// ---------------------------------------------------------------------------

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid MongoDB ObjectId');

const text = (max: number) => z.string().trim().min(1, 'Cannot be empty').max(max);

const email = z.string().trim().toLowerCase().email('Invalid email format').max(254);

/** Accepts "+91 98765-43210", "(022) 1234 5678" etc. and stores digits with an optional leading +. */
const phone = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s\-().]/g, ''))
  .pipe(z.string().regex(/^\+?[1-9]\d{6,14}$/, 'Invalid phone number (7-15 digits, optional leading +)'));

const date = z.coerce.date({ error: 'Invalid date' });

const pastOrToday = date.refine((value) => value.getTime() <= Date.now(), 'Date cannot be in the future');

const MAX_AGE_YEARS = 130;

const dateOfBirth = pastOrToday.refine((value) => {
  const oldest = new Date();
  oldest.setFullYear(oldest.getFullYear() - MAX_AGE_YEARS);
  return value >= oldest;
}, `Date of birth cannot be more than ${MAX_AGE_YEARS} years ago`);

const list = <T extends z.ZodType>(item: T, max: number) =>
  z.array(item).max(max, `At most ${max} entries are allowed`);

const endNotBeforeStart = (
  start: Date | undefined,
  end: Date | undefined,
  ctx: z.RefinementCtx,
  endField: string,
  message: string,
) => {
  if (start && end && end < start) ctx.addIssue({ code: 'custom', path: [endField], message });
};

const singlePrimary = (entries: Array<{ isPrimary?: boolean }>, label: string, ctx: z.RefinementCtx) => {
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

const IDENTITY_NUMBER_RULES: Partial<Record<(typeof IDENTITY_DOCUMENT_TYPES)[number], [RegExp, string]>> = {
  aadhaar: [/^\d{12}$/, 'Aadhaar number must be 12 digits'],
  pan: [/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN must look like ABCDE1234F'],
  passport: [/^[A-Z0-9]{6,9}$/, 'Passport number must be 6-9 letters or digits'],
  voter_id: [/^[A-Z]{3}\d{7}$/, 'Voter ID must look like ABC1234567'],
};

const identityDocumentSchema = z
  .object({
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
    endNotBeforeStart(doc.issuedOn, doc.expiresOn, ctx, 'expiresOn', 'Expiry date cannot be before issue date');
  });

const abhaSchema = z
  .object({
    number: z
      .string()
      .trim()
      .transform((value) => value.replace(/[\s-]/g, ''))
      .pipe(z.string().regex(/^\d{14}$/, 'ABHA number must be 14 digits'))
      .optional(),
    address: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9._]{3,50}@[a-z]{2,20}$/, 'ABHA address must look like name@abdm')
      .optional(),
  })
  .strict()
  .refine((value) => value.number || value.address, 'Provide an ABHA number or ABHA address');

const allergySchema = z
  .object({
    allergen: text(200),
    type: z.enum(ALLERGY_TYPES),
    reaction: text(500).optional(),
    severity: z.enum(ALLERGY_SEVERITIES),
    notedOn: pastOrToday.optional(),
    notes: text(1000).optional(),
  })
  .strict();

const chronicConditionSchema = z
  .object({
    name: text(200),
    diagnosedOn: pastOrToday.optional(),
    status: z.enum(CONDITION_STATUSES),
    notes: text(1000).optional(),
  })
  .strict();

const medicationSchema = z
  .object({
    name: text(200),
    dosage: text(100).optional(),
    frequency: text(100).optional(),
    route: z.enum(MEDICATION_ROUTES).optional(),
    startDate: date.optional(),
    endDate: date.optional(),
    prescribedBy: text(200).optional(),
    reason: text(500).optional(),
    notes: text(1000).optional(),
  })
  .strict()
  .superRefine((med, ctx) =>
    endNotBeforeStart(med.startDate, med.endDate, ctx, 'endDate', 'End date cannot be before start date'),
  );

const surgerySchema = z
  .object({
    procedure: text(200),
    performedOn: pastOrToday.optional(),
    hospitalName: text(200).optional(),
    surgeonName: text(200).optional(),
    notes: text(1000).optional(),
  })
  .strict();

const hospitalizationSchema = z
  .object({
    reason: text(500),
    hospitalName: text(200).optional(),
    admittedOn: pastOrToday.optional(),
    dischargedOn: pastOrToday.optional(),
    notes: text(1000).optional(),
  })
  .strict()
  .superRefine((stay, ctx) =>
    endNotBeforeStart(stay.admittedOn, stay.dischargedOn, ctx, 'dischargedOn', 'Discharge date cannot be before admission date'),
  );

const familyHistorySchema = z
  .object({
    relation: z.enum(FAMILY_RELATIONS),
    condition: text(200),
    ageAtDiagnosis: z.number().int().min(0).max(150).optional(),
    isDeceased: z.boolean().optional(),
    notes: text(1000).optional(),
  })
  .strict();

const immunizationSchema = z
  .object({
    vaccine: text(200),
    doseNumber: z.number().int().min(1).max(20).optional(),
    administeredOn: pastOrToday.optional(),
    nextDueOn: date.optional(),
    batchNumber: text(100).optional(),
    administeredBy: text(200).optional(),
    notes: text(1000).optional(),
  })
  .strict()
  .superRefine((shot, ctx) =>
    endNotBeforeStart(shot.administeredOn, shot.nextDueOn, ctx, 'nextDueOn', 'Next due date cannot be before the administered date'),
  );

const lifestyleSchema = z
  .object({
    smokingStatus: z.enum(SMOKING_STATUSES).optional(),
    alcoholConsumption: z.enum(ALCOHOL_CONSUMPTION_LEVELS).optional(),
    tobaccoUse: z.enum(TOBACCO_USE_LEVELS).optional(),
    physicalActivityLevel: z.enum(ACTIVITY_LEVELS).optional(),
    dietPreference: z.enum(DIET_PREFERENCES).optional(),
    sleepHoursPerDay: z.number().min(0).max(24).optional(),
  })
  .strict();

const emergencyContactSchema = z
  .object({
    name: text(200),
    relationship: text(100),
    phone,
    alternatePhone: phone.optional(),
    email: email.optional(),
    isPrimary: z.boolean().default(false),
  })
  .strict();

const insurancePolicySchema = z
  .object({
    providerName: text(200),
    policyNumber: text(100),
    planName: text(200).optional(),
    coverageType: z.enum(INSURANCE_COVERAGE_TYPES).optional(),
    policyHolderName: text(200).optional(),
    relationshipToHolder: z.enum(POLICY_HOLDER_RELATIONS).optional(),
    sumInsured: z.number().min(0).optional(),
    validFrom: date.optional(),
    validUntil: date.optional(),
    isPrimary: z.boolean().default(false),
  })
  .strict()
  .superRefine((policy, ctx) =>
    endNotBeforeStart(policy.validFrom, policy.validUntil, ctx, 'validUntil', 'Policy end date cannot be before start date'),
  );

const familyDoctorSchema = z
  .object({
    name: text(200),
    phone: phone.optional(),
    clinicName: text(200).optional(),
    specialization: text(200).optional(),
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

const consentSchema = z
  .object({
    dataSharingWithDoctors: z.boolean(),
    marketingCommunications: z.boolean(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Profile field groups
// ---------------------------------------------------------------------------

/** Fields that must be present when a profile is created. */
const requiredFields = {
  firstName: text(100),
  gender: z.enum(GENDERS),
  dateOfBirth,
  phone,
};

/** Every other profile field a patient may fill in. */
const optionalFields = {
  // Personal
  salutation: z.enum(SALUTATIONS),
  middleName: text(100),
  lastName: text(100),
  bloodGroup: z.enum(BLOOD_GROUPS),
  maritalStatus: z.enum(MARITAL_STATUSES),
  nationality: text(100),
  religion: text(100),
  occupation: text(200),
  educationLevel: z.enum(EDUCATION_LEVELS),
  preferredLanguage: text(50),
  languagesSpoken: list(text(50), LIMITS.languages),

  // Contact
  alternatePhone: phone,
  whatsappNumber: phone,
  email,
  address: addressSchema,

  // Health identifiers
  abha: abhaSchema,
  identityDocuments: list(identityDocumentSchema, LIMITS.identityDocuments).refine(
    (docs) => new Set(docs.map((doc) => doc.type)).size === docs.length,
    'Each identity document type can only be added once',
  ),

  // Body measurements
  heightCm: z.number().min(20).max(300),
  weightKg: z.number().min(0.5).max(700),

  // Medical history
  allergies: list(allergySchema, LIMITS.allergies),
  chronicConditions: list(chronicConditionSchema, LIMITS.chronicConditions),
  currentMedications: list(medicationSchema, LIMITS.currentMedications),
  pastSurgeries: list(surgerySchema, LIMITS.pastSurgeries),
  hospitalizations: list(hospitalizationSchema, LIMITS.hospitalizations),
  familyMedicalHistory: list(familyHistorySchema, LIMITS.familyMedicalHistory),
  immunizations: list(immunizationSchema, LIMITS.immunizations),
  disabilities: list(text(200), LIMITS.disabilities),
  pregnancyStatus: z.enum(PREGNANCY_STATUSES),
  expectedDeliveryDate: date,
  isOrganDonor: z.boolean(),

  // Lifestyle
  lifestyle: lifestyleSchema,

  // Care network
  emergencyContacts: list(emergencyContactSchema, LIMITS.emergencyContacts).superRefine((contacts, ctx) =>
    singlePrimary(contacts, 'emergency contact', ctx),
  ),
  insurancePolicies: list(insurancePolicySchema, LIMITS.insurancePolicies).superRefine((policies, ctx) =>
    singlePrimary(policies, 'insurance policy', ctx),
  ),
  familyDoctor: familyDoctorSchema,

  // Preferences
  communicationPreferences: communicationPreferencesSchema,
  preferredContactMethod: z.enum(CONTACT_METHODS),
  consent: consentSchema,
};

/** Fields only administrators may set. */
const adminOnlyFields = {
  status: z.enum(PATIENT_STATUSES),
};

type Shape = Record<string, z.ZodType>;

const allOptional = <T extends Shape>(shape: T) =>
  Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.optional()])) as {
    [K in keyof T]: z.ZodOptional<T[K]>;
  };

/** On update, `null` clears an optional field; arrays can also be cleared by sending []. */
const allClearable = <T extends Shape>(shape: T) =>
  Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.nullable().optional()])) as {
    [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K]>>;
  };

const notEmpty = (value: Record<string, unknown>) => Object.keys(value).length > 0;

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/** POST /me — a patient creates their own profile. */
export const createPatientProfileSchema = z
  .object({ ...requiredFields, ...allOptional(optionalFields) })
  .strict();

/** PATCH /me — a patient edits their own profile. Only the fields sent are changed. */
export const updatePatientProfileSchema = z
  .object({ ...allOptional(requiredFields), ...allClearable(optionalFields) })
  .strict()
  .refine(notEmpty, 'At least one field is required');

/** POST /admin — an administrator creates a profile for an existing patient account. */
export const adminCreatePatientProfileSchema = z
  .object({
    userId: objectId,
    ...requiredFields,
    ...allOptional(optionalFields),
    ...allOptional(adminOnlyFields),
  })
  .strict();

/** PATCH /admin/:id — an administrator edits any field of any profile. */
export const adminUpdatePatientProfileSchema = z
  .object({
    ...allOptional(requiredFields),
    ...allClearable(optionalFields),
    ...allOptional(adminOnlyFields),
  })
  .strict()
  .refine(notEmpty, 'At least one field is required');

export const patientProfileIdSchema = z.object({ id: objectId }).strict();

export const patientProfileListSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
    gender: z.enum(GENDERS).optional(),
    bloodGroup: z.enum(BLOOD_GROUPS).optional(),
    status: z.enum(PATIENT_STATUSES).optional(),
    city: z.string().trim().max(100).optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'firstName', 'dateOfBirth', 'patientCode']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export type CreatePatientProfileInput = z.infer<typeof createPatientProfileSchema>;
export type UpdatePatientProfileInput = z.infer<typeof updatePatientProfileSchema>;
export type AdminCreatePatientProfileInput = z.infer<typeof adminCreatePatientProfileSchema>;
export type AdminUpdatePatientProfileInput = z.infer<typeof adminUpdatePatientProfileSchema>;
export type PatientProfileListQuery = z.infer<typeof patientProfileListSchema>;
