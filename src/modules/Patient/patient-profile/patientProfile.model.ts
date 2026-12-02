import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { storedAssetSchema, type StoredAsset } from '../../file-manager/index.js';

// ---------------------------------------------------------------------------
// Allowed values for enumerated fields
// ---------------------------------------------------------------------------

export const SALUTATIONS = ['mr', 'mrs', 'ms', 'miss', 'dr', 'master', 'baby', 'mx'] as const;

export const GENDERS = ['male', 'female', 'other', 'prefer_not_to_say'] as const;

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'unknown'] as const;

export const MARITAL_STATUSES = [
  'single',
  'married',
  'divorced',
  'widowed',
  'separated',
  'other',
  'prefer_not_to_say',
] as const;

export const EDUCATION_LEVELS = [
  'none',
  'primary',
  'secondary',
  'higher_secondary',
  'diploma',
  'graduate',
  'postgraduate',
  'doctorate',
  'other',
] as const;

export const IDENTITY_DOCUMENT_TYPES = [
  'aadhaar',
  'pan',
  'passport',
  'driving_license',
  'voter_id',
  'other',
] as const;

export const ALLERGY_TYPES = ['drug', 'food', 'environmental', 'insect', 'latex', 'other'] as const;

export const ALLERGY_SEVERITIES = ['mild', 'moderate', 'severe', 'life_threatening'] as const;

export const CONDITION_STATUSES = ['active', 'controlled', 'in_remission', 'resolved'] as const;

export const MEDICATION_ROUTES = [
  'oral',
  'topical',
  'injection',
  'inhalation',
  'sublingual',
  'rectal',
  'ophthalmic',
  'otic',
  'nasal',
  'other',
] as const;

export const FAMILY_RELATIONS = [
  'father',
  'mother',
  'brother',
  'sister',
  'son',
  'daughter',
  'paternal_grandfather',
  'paternal_grandmother',
  'maternal_grandfather',
  'maternal_grandmother',
  'uncle',
  'aunt',
  'cousin',
  'other',
] as const;

export const PREGNANCY_STATUSES = ['not_pregnant', 'pregnant', 'postpartum', 'unknown', 'not_applicable'] as const;

export const SMOKING_STATUSES = ['never', 'former', 'current', 'unknown'] as const;

export const ALCOHOL_CONSUMPTION_LEVELS = ['none', 'occasional', 'moderate', 'heavy', 'former', 'unknown'] as const;

export const TOBACCO_USE_LEVELS = ['never', 'former', 'current', 'unknown'] as const;

export const ACTIVITY_LEVELS = ['sedentary', 'light', 'moderate', 'active', 'very_active'] as const;

export const DIET_PREFERENCES = [
  'vegetarian',
  'non_vegetarian',
  'eggetarian',
  'vegan',
  'jain',
  'other',
] as const;

export const CONTACT_METHODS = ['phone', 'sms', 'whatsapp', 'email'] as const;

export const INSURANCE_COVERAGE_TYPES = ['individual', 'family_floater', 'group', 'government', 'other'] as const;

export const POLICY_HOLDER_RELATIONS = ['self', 'spouse', 'parent', 'child', 'employer', 'other'] as const;

export const PATIENT_STATUSES = ['active', 'inactive'] as const;

/** Upper bounds that keep a single profile document small and bounded. */
export const LIMITS = {
  languages: 10,
  identityDocuments: 6,
  allergies: 50,
  chronicConditions: 50,
  currentMedications: 50,
  pastSurgeries: 50,
  hospitalizations: 50,
  familyMedicalHistory: 50,
  immunizations: 100,
  disabilities: 20,
  emergencyContacts: 5,
  insurancePolicies: 5,
} as const;

type Values<T extends readonly unknown[]> = T[number];

export interface PatientAddress {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  district?: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface IdentityDocument {
  type: Values<typeof IDENTITY_DOCUMENT_TYPES>;
  number: string;
  issuingAuthority?: string;
  issuedOn?: Date;
  expiresOn?: Date;
}

export interface AbhaDetails {
  number?: string;
  address?: string;
}

export interface Allergy {
  allergen: string;
  type: Values<typeof ALLERGY_TYPES>;
  reaction?: string;
  severity: Values<typeof ALLERGY_SEVERITIES>;
  notedOn?: Date;
  notes?: string;
}

export interface ChronicCondition {
  name: string;
  diagnosedOn?: Date;
  status: Values<typeof CONDITION_STATUSES>;
  notes?: string;
}

export interface Medication {
  name: string;
  dosage?: string;
  frequency?: string;
  route?: Values<typeof MEDICATION_ROUTES>;
  startDate?: Date;
  endDate?: Date;
  prescribedBy?: string;
  reason?: string;
  notes?: string;
}

export interface Surgery {
  procedure: string;
  performedOn?: Date;
  hospitalName?: string;
  surgeonName?: string;
  notes?: string;
}

export interface Hospitalization {
  reason: string;
  hospitalName?: string;
  admittedOn?: Date;
  dischargedOn?: Date;
  notes?: string;
}

export interface FamilyHistoryEntry {
  relation: Values<typeof FAMILY_RELATIONS>;
  condition: string;
  ageAtDiagnosis?: number;
  isDeceased?: boolean;
  notes?: string;
}

export interface Immunization {
  vaccine: string;
  doseNumber?: number;
  administeredOn?: Date;
  nextDueOn?: Date;
  batchNumber?: string;
  administeredBy?: string;
  notes?: string;
}

export interface Lifestyle {
  smokingStatus?: Values<typeof SMOKING_STATUSES>;
  alcoholConsumption?: Values<typeof ALCOHOL_CONSUMPTION_LEVELS>;
  tobaccoUse?: Values<typeof TOBACCO_USE_LEVELS>;
  physicalActivityLevel?: Values<typeof ACTIVITY_LEVELS>;
  dietPreference?: Values<typeof DIET_PREFERENCES>;
  sleepHoursPerDay?: number;
}

export interface EmergencyContact {
  name: string;
  relationship: string;
  phone: string;
  alternatePhone?: string;
  email?: string;
  isPrimary: boolean;
}

export interface InsurancePolicy {
  providerName: string;
  policyNumber: string;
  planName?: string;
  coverageType?: Values<typeof INSURANCE_COVERAGE_TYPES>;
  policyHolderName?: string;
  relationshipToHolder?: Values<typeof POLICY_HOLDER_RELATIONS>;
  sumInsured?: number;
  validFrom?: Date;
  validUntil?: Date;
  isPrimary: boolean;
}

export interface FamilyDoctor {
  name: string;
  phone?: string;
  clinicName?: string;
  specialization?: string;
}

export interface CommunicationPreferences {
  email: boolean;
  sms: boolean;
  whatsapp: boolean;
  phoneCall: boolean;
}

export interface Consent {
  dataSharingWithDoctors: boolean;
  marketingCommunications: boolean;
  updatedAt?: Date;
}

export interface IPatientProfile extends Document {
  userId: Types.ObjectId;
  patientCode: string;

  // Personal
  salutation?: Values<typeof SALUTATIONS>;
  firstName: string;
  middleName?: string;
  lastName?: string;
  gender: Values<typeof GENDERS>;
  dateOfBirth: Date;
  bloodGroup: Values<typeof BLOOD_GROUPS>;
  maritalStatus?: Values<typeof MARITAL_STATUSES>;
  nationality?: string;
  religion?: string;
  occupation?: string;
  educationLevel?: Values<typeof EDUCATION_LEVELS>;
  preferredLanguage?: string;
  languagesSpoken: string[];
  profilePhoto?: StoredAsset;

  // Contact
  phone: string;
  alternatePhone?: string;
  whatsappNumber?: string;
  email?: string;
  address?: PatientAddress;

  // Health identifiers
  abha?: AbhaDetails;
  identityDocuments: IdentityDocument[];

  // Body measurements
  heightCm?: number;
  weightKg?: number;

  // Medical history
  allergies: Allergy[];
  chronicConditions: ChronicCondition[];
  currentMedications: Medication[];
  pastSurgeries: Surgery[];
  hospitalizations: Hospitalization[];
  familyMedicalHistory: FamilyHistoryEntry[];
  immunizations: Immunization[];
  disabilities: string[];
  pregnancyStatus?: Values<typeof PREGNANCY_STATUSES>;
  expectedDeliveryDate?: Date;
  isOrganDonor?: boolean;

  // Lifestyle
  lifestyle?: Lifestyle;

  // Care network
  emergencyContacts: EmergencyContact[];
  insurancePolicies: InsurancePolicy[];
  familyDoctor?: FamilyDoctor;

  // Preferences
  communicationPreferences: CommunicationPreferences;
  preferredContactMethod?: Values<typeof CONTACT_METHODS>;
  consent: Consent;

  // Administration
  status: Values<typeof PATIENT_STATUSES>;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const str = (maxlength: number, required = false) => ({
  type: String,
  trim: true,
  maxlength,
  ...(required ? { required: true } : {}),
});

const oneOf = <T extends readonly string[]>(values: T, required = false) => ({
  type: String,
  enum: values as unknown as string[],
  ...(required ? { required: true } : {}),
});

const sub = <T>(definition: Record<string, unknown>) =>
  new Schema<T>(definition, { _id: true });

const embedded = <T>(definition: Record<string, unknown>) =>
  new Schema<T>(definition, { _id: false });

const bounded = (max: number) => ({
  validator: (value: unknown[]) => !Array.isArray(value) || value.length <= max,
  message: `At most ${max} entries are allowed`,
});

const addressSchema = embedded<PatientAddress>({
  line1: str(200, true),
  line2: str(200),
  landmark: str(200),
  city: str(100, true),
  district: str(100),
  state: str(100, true),
  postalCode: str(20, true),
  country: str(100, true),
});

const identityDocumentSchema = sub<IdentityDocument>({
  type: oneOf(IDENTITY_DOCUMENT_TYPES, true),
  number: str(50, true),
  issuingAuthority: str(200),
  issuedOn: Date,
  expiresOn: Date,
});

const abhaSchema = embedded<AbhaDetails>({
  number: str(20),
  address: { ...str(100), lowercase: true },
});

const allergySchema = sub<Allergy>({
  allergen: str(200, true),
  type: oneOf(ALLERGY_TYPES, true),
  reaction: str(500),
  severity: oneOf(ALLERGY_SEVERITIES, true),
  notedOn: Date,
  notes: str(1000),
});

const chronicConditionSchema = sub<ChronicCondition>({
  name: str(200, true),
  diagnosedOn: Date,
  status: oneOf(CONDITION_STATUSES, true),
  notes: str(1000),
});

const medicationSchema = sub<Medication>({
  name: str(200, true),
  dosage: str(100),
  frequency: str(100),
  route: oneOf(MEDICATION_ROUTES),
  startDate: Date,
  endDate: Date,
  prescribedBy: str(200),
  reason: str(500),
  notes: str(1000),
});

const surgerySchema = sub<Surgery>({
  procedure: str(200, true),
  performedOn: Date,
  hospitalName: str(200),
  surgeonName: str(200),
  notes: str(1000),
});

const hospitalizationSchema = sub<Hospitalization>({
  reason: str(500, true),
  hospitalName: str(200),
  admittedOn: Date,
  dischargedOn: Date,
  notes: str(1000),
});

const familyHistorySchema = sub<FamilyHistoryEntry>({
  relation: oneOf(FAMILY_RELATIONS, true),
  condition: str(200, true),
  ageAtDiagnosis: { type: Number, min: 0, max: 150 },
  isDeceased: Boolean,
  notes: str(1000),
});

const immunizationSchema = sub<Immunization>({
  vaccine: str(200, true),
  doseNumber: { type: Number, min: 1, max: 20 },
  administeredOn: Date,
  nextDueOn: Date,
  batchNumber: str(100),
  administeredBy: str(200),
  notes: str(1000),
});

const lifestyleSchema = embedded<Lifestyle>({
  smokingStatus: oneOf(SMOKING_STATUSES),
  alcoholConsumption: oneOf(ALCOHOL_CONSUMPTION_LEVELS),
  tobaccoUse: oneOf(TOBACCO_USE_LEVELS),
  physicalActivityLevel: oneOf(ACTIVITY_LEVELS),
  dietPreference: oneOf(DIET_PREFERENCES),
  sleepHoursPerDay: { type: Number, min: 0, max: 24 },
});

const emergencyContactSchema = sub<EmergencyContact>({
  name: str(200, true),
  relationship: str(100, true),
  phone: str(20, true),
  alternatePhone: str(20),
  email: { ...str(254), lowercase: true },
  isPrimary: { type: Boolean, default: false },
});

const insurancePolicySchema = sub<InsurancePolicy>({
  providerName: str(200, true),
  policyNumber: str(100, true),
  planName: str(200),
  coverageType: oneOf(INSURANCE_COVERAGE_TYPES),
  policyHolderName: str(200),
  relationshipToHolder: oneOf(POLICY_HOLDER_RELATIONS),
  sumInsured: { type: Number, min: 0 },
  validFrom: Date,
  validUntil: Date,
  isPrimary: { type: Boolean, default: false },
});

const familyDoctorSchema = embedded<FamilyDoctor>({
  name: str(200, true),
  phone: str(20),
  clinicName: str(200),
  specialization: str(200),
});

const communicationPreferencesSchema = embedded<CommunicationPreferences>({
  email: { type: Boolean, default: true },
  sms: { type: Boolean, default: true },
  whatsapp: { type: Boolean, default: false },
  phoneCall: { type: Boolean, default: true },
});

const consentSchema = embedded<Consent>({
  dataSharingWithDoctors: { type: Boolean, default: false },
  marketingCommunications: { type: Boolean, default: false },
  updatedAt: Date,
});

const PatientProfileSchema = new Schema<IPatientProfile>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    patientCode: { type: String, required: true, trim: true, uppercase: true },

    // Personal
    salutation: oneOf(SALUTATIONS),
    firstName: str(100, true),
    middleName: str(100),
    lastName: str(100),
    gender: oneOf(GENDERS, true),
    dateOfBirth: { type: Date, required: true },
    bloodGroup: { ...oneOf(BLOOD_GROUPS), default: 'unknown' },
    maritalStatus: oneOf(MARITAL_STATUSES),
    nationality: str(100),
    religion: str(100),
    occupation: str(200),
    educationLevel: oneOf(EDUCATION_LEVELS),
    preferredLanguage: str(50),
    languagesSpoken: { type: [str(50)], default: [], validate: bounded(LIMITS.languages) },
    profilePhoto: { type: storedAssetSchema },

    // Contact
    phone: str(20, true),
    alternatePhone: str(20),
    whatsappNumber: str(20),
    email: { ...str(254), lowercase: true },
    address: { type: addressSchema },

    // Health identifiers
    abha: { type: abhaSchema },
    identityDocuments: {
      type: [identityDocumentSchema],
      default: [],
      validate: bounded(LIMITS.identityDocuments),
    },

    // Body measurements
    heightCm: { type: Number, min: 20, max: 300 },
    weightKg: { type: Number, min: 0.5, max: 700 },

    // Medical history
    allergies: { type: [allergySchema], default: [], validate: bounded(LIMITS.allergies) },
    chronicConditions: {
      type: [chronicConditionSchema],
      default: [],
      validate: bounded(LIMITS.chronicConditions),
    },
    currentMedications: {
      type: [medicationSchema],
      default: [],
      validate: bounded(LIMITS.currentMedications),
    },
    pastSurgeries: { type: [surgerySchema], default: [], validate: bounded(LIMITS.pastSurgeries) },
    hospitalizations: {
      type: [hospitalizationSchema],
      default: [],
      validate: bounded(LIMITS.hospitalizations),
    },
    familyMedicalHistory: {
      type: [familyHistorySchema],
      default: [],
      validate: bounded(LIMITS.familyMedicalHistory),
    },
    immunizations: {
      type: [immunizationSchema],
      default: [],
      validate: bounded(LIMITS.immunizations),
    },
    disabilities: { type: [str(200)], default: [], validate: bounded(LIMITS.disabilities) },
    pregnancyStatus: oneOf(PREGNANCY_STATUSES),
    expectedDeliveryDate: Date,
    isOrganDonor: Boolean,

    // Lifestyle
    lifestyle: { type: lifestyleSchema },

    // Care network
    emergencyContacts: {
      type: [emergencyContactSchema],
      default: [],
      validate: bounded(LIMITS.emergencyContacts),
    },
    insurancePolicies: {
      type: [insurancePolicySchema],
      default: [],
      validate: bounded(LIMITS.insurancePolicies),
    },
    familyDoctor: { type: familyDoctorSchema },

    // Preferences
    communicationPreferences: { type: communicationPreferencesSchema, default: () => ({}) },
    preferredContactMethod: oneOf(CONTACT_METHODS),
    consent: { type: consentSchema, default: () => ({}) },

    // Administration
    status: { ...oneOf(PATIENT_STATUSES), default: 'active' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// Rules spanning several top-level fields are checked here, on the merged
// document, so they also hold after partial (PATCH) updates.
PatientProfileSchema.pre('validate', function () {
  if (this.expectedDeliveryDate && this.pregnancyStatus !== 'pregnant') {
    this.invalidate(
      'expectedDeliveryDate',
      'Expected delivery date can only be set when pregnancy status is "pregnant"',
    );
  }
});

PatientProfileSchema.index({ userId: 1 }, { unique: true });
PatientProfileSchema.index({ patientCode: 1 }, { unique: true });
PatientProfileSchema.index({ phone: 1 });
PatientProfileSchema.index({ status: 1, createdAt: -1 });
PatientProfileSchema.index({ 'address.city': 1 });
PatientProfileSchema.index(
  { 'abha.number': 1 },
  { unique: true, partialFilterExpression: { 'abha.number': { $type: 'string' } } },
);

export const PatientProfile: Model<IPatientProfile> =
  mongoose.models.PatientProfile ||
  mongoose.model<IPatientProfile>('PatientProfile', PatientProfileSchema);
