import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { storedAssetSchema, type StoredAsset } from '../../file-manager/index.js';

// ---------------------------------------------------------------------------
// Allowed values for enumerated fields
// ---------------------------------------------------------------------------

export const SALUTATIONS = ['dr', 'prof', 'mr', 'mrs', 'ms', 'mx'] as const;

export const GENDERS = ['male', 'female', 'other', 'prefer_not_to_say'] as const;

export const IDENTITY_DOCUMENT_TYPES = ['aadhaar', 'pan', 'passport', 'driving_license', 'voter_id', 'other'] as const;

export const VERIFICATION_STATUSES = ['pending', 'under_review', 'verified', 'rejected'] as const;

export const REGISTRATION_TYPES = ['permanent', 'provisional', 'temporary'] as const;

export const QUALIFICATION_LEVELS = [
  'bachelor', // MBBS, BDS, BAMS, BHMS, BUMS, BPT ...
  'diploma',
  'master', // MD, MS, MDS ...
  'super_speciality', // DM, MCh
  'fellowship',
  'doctorate', // PhD
  'certificate',
  'other',
] as const;

export const SYSTEMS_OF_MEDICINE = [
  'allopathy',
  'dentistry',
  'ayurveda',
  'homeopathy',
  'unani',
  'siddha',
  'naturopathy',
  'physiotherapy',
  'other',
] as const;

export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'visiting', 'consultant', 'resident', 'intern', 'other'] as const;

export const PRACTICE_LOCATION_TYPES = ['own_clinic', 'clinic', 'hospital', 'diagnostic_centre', 'online_only', 'other'] as const;

export const DAYS_OF_WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

export const CONSULTATION_MODES = ['in_person', 'video', 'audio', 'chat', 'home_visit'] as const;

export const PATIENT_AGE_GROUPS = ['newborn', 'infant', 'child', 'adolescent', 'adult', 'senior'] as const;

export const PAYMENT_METHODS = ['cash', 'upi', 'card', 'net_banking', 'wallet', 'insurance'] as const;

export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED'] as const;

export const CONTACT_METHODS = ['phone', 'sms', 'whatsapp', 'email'] as const;

export const BANK_ACCOUNT_TYPES = ['savings', 'current'] as const;

export const DOCTOR_STATUSES = ['active', 'inactive', 'suspended'] as const;

/** Upper bounds that keep a single profile document small and bounded. */
export const LIMITS = {
  languages: 15,
  identityDocuments: 6,
  registrations: 10,
  qualifications: 20,
  specializations: 10,
  servicesOffered: 100,
  conditionsTreated: 100,
  workExperience: 30,
  practiceLocations: 10,
  weeklySlotsPerLocation: 50,
  consultationFees: CONSULTATION_MODES.length,
  certifications: 30,
  awards: 50,
  memberships: 30,
  publications: 100,
  socialLinks: 10,
  amenities: 30,
  locationPhotos: 10,
  acceptedInsuranceProviders: 100,
} as const;

/** Lower-case words joined by single hyphens, e.g. "dr-anita-sharma-cardiologist". */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 24-hour clock time, e.g. "09:30" or "18:00". */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface DoctorAddress {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  district?: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface GeoPoint {
  type: 'Point';
  /** [longitude, latitude] */
  coordinates: [number, number];
}

export interface IdentityDocument {
  type: Values<typeof IDENTITY_DOCUMENT_TYPES>;
  number: string;
  issuingAuthority?: string;
  issuedOn?: Date;
  expiresOn?: Date;
  document?: StoredAsset;
}

export interface MedicalRegistration {
  /** e.g. "National Medical Commission", "Maharashtra Medical Council", "Dental Council of India". */
  council: string;
  registrationNumber: string;
  registrationType: Values<typeof REGISTRATION_TYPES>;
  registrationYear?: number;
  issuedOn?: Date;
  state?: string;
  validUntil?: Date;
  isPrimary: boolean;
  certificate?: StoredAsset;
  verificationStatus: Values<typeof VERIFICATION_STATUSES>;
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
}

export interface Qualification {
  /** e.g. "MBBS", "MD", "MS", "DM", "BDS". */
  degree: string;
  level: Values<typeof QUALIFICATION_LEVELS>;
  specialization?: string;
  institution: string;
  university?: string;
  country?: string;
  yearOfCompletion: number;
  certificate?: StoredAsset;
  verificationStatus: Values<typeof VERIFICATION_STATUSES>;
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
}

export interface WorkExperience {
  organization: string;
  designation: string;
  department?: string;
  employmentType?: Values<typeof EMPLOYMENT_TYPES>;
  city?: string;
  startDate: Date;
  endDate?: Date;
  isCurrent: boolean;
  description?: string;
}

export interface TimeSlot {
  dayOfWeek: Values<typeof DAYS_OF_WEEK>;
  startTime: string;
  endTime: string;
  consultationModes: Array<Values<typeof CONSULTATION_MODES>>;
}

export interface PracticeLocation {
  /** Set when this location is an organization the doctor is a member of. */
  organizationId?: Types.ObjectId;
  name: string;
  type: Values<typeof PRACTICE_LOCATION_TYPES>;
  address?: DoctorAddress;
  location?: GeoPoint;
  phone?: string;
  email?: string;
  designationAtLocation?: string;
  /** Clinical Establishments Act (or state equivalent) registration of the facility. */
  establishmentRegistrationNumber?: string;
  establishmentCertificate?: StoredAsset;
  weeklySchedule: TimeSlot[];
  slotDurationMinutes?: number;
  maxPatientsPerSlot: number;
  /** In-person fee at this location; overrides the general in_person fee when set. */
  inPersonFee?: number;
  paymentMethods: Array<Values<typeof PAYMENT_METHODS>>;
  amenities: string[];
  photos: StoredAsset[];
  isPrimary: boolean;
  isActive: boolean;
}

export interface ConsultationFee {
  mode: Values<typeof CONSULTATION_MODES>;
  amount: number;
  currency: Values<typeof CURRENCIES>;
  followUpAmount?: number;
  followUpValidityDays?: number;
}

export interface Certification {
  name: string;
  issuer: string;
  credentialId?: string;
  issuedOn?: Date;
  expiresOn?: Date;
  certificate?: StoredAsset;
}

export interface Award {
  title: string;
  issuer?: string;
  year?: number;
  description?: string;
}

export interface Membership {
  /** e.g. "Indian Medical Association". */
  organization: string;
  membershipId?: string;
  role?: string;
  since?: number;
  validUntil?: Date;
}

export interface Publication {
  title: string;
  journal?: string;
  publishedOn?: Date;
  authors?: string;
  doi?: string;
  url?: string;
}

export interface SocialLink {
  platform: string;
  url: string;
}

export interface PayoutDetails {
  accountHolderName?: string;
  bankName?: string;
  branchName?: string;
  /** Hidden from normal queries; select it explicitly when needed. */
  accountNumber?: string;
  accountType?: Values<typeof BANK_ACCOUNT_TYPES>;
  ifscCode?: string;
  upiId?: string;
  gstNumber?: string;
  verificationStatus: Values<typeof VERIFICATION_STATUSES>;
}

export interface ProfessionalIndemnity {
  provider: string;
  policyNumber: string;
  coverageAmount?: number;
  validFrom?: Date;
  validUntil?: Date;
  document?: StoredAsset;
}

export interface Agreements {
  termsAcceptedAt?: Date;
  privacyPolicyAcceptedAt?: Date;
  /** Telemedicine Practice Guidelines (India, 2020): required before online consultations. */
  telemedicineGuidelinesAcceptedAt?: Date;
}

export interface CommunicationPreferences {
  email: boolean;
  sms: boolean;
  whatsapp: boolean;
  phoneCall: boolean;
}

export interface DoctorStats {
  totalConsultations: number;
  totalPatients: number;
}

/**
 * Patient rating of the doctor, built from published reviews.
 * Maintained inside MongoDB by the review module (atomic per-review deltas, plus a
 * scheduled full recount); never set through the API.
 */
export interface DoctorRatingSummary {
  averageRating: number;
  totalReviews: number;
  /** Sum of all published star ratings; averageRating = ratingSum / totalReviews. */
  ratingSum: number;
  fiveStar: number;
  fourStar: number;
  threeStar: number;
  twoStar: number;
  oneStar: number;
  updatedAt?: Date;
}

export interface IDoctorProfile extends Document {
  userId: Types.ObjectId;
  doctorCode: string;
  slug?: string;

  // Personal
  salutation: Values<typeof SALUTATIONS>;
  firstName: string;
  middleName?: string;
  lastName?: string;
  gender: Values<typeof GENDERS>;
  dateOfBirth?: Date;
  nationality?: string;
  languagesSpoken: string[];
  profilePhoto?: StoredAsset;
  coverPhoto?: StoredAsset;
  headline?: string;
  bio?: string;

  // Contact
  phone: string;
  alternatePhone?: string;
  whatsappNumber?: string;
  email?: string;
  address?: DoctorAddress;
  website?: string;
  socialLinks: SocialLink[];

  // Identity & professional IDs
  identityDocuments: IdentityDocument[];
  /** Healthcare Professionals Registry ID (ABDM). */
  hprId?: string;
  registrations: MedicalRegistration[];

  // Education & expertise
  systemOfMedicine: Values<typeof SYSTEMS_OF_MEDICINE>;
  qualifications: Qualification[];
  primarySpecialization: string;
  additionalSpecializations: string[];
  servicesOffered: string[];
  conditionsTreated: string[];
  patientAgeGroups: Array<Values<typeof PATIENT_AGE_GROUPS>>;

  // Experience
  practiceStartYear?: number;
  workExperience: WorkExperience[];

  // Practice & consultation
  timezone: string;
  practiceLocations: PracticeLocation[];
  consultationModes: Array<Values<typeof CONSULTATION_MODES>>;
  consultationFees: ConsultationFee[];
  homeVisitRadiusKm?: number;
  acceptedInsuranceProviders: string[];
  isAcceptingNewPatients: boolean;
  availableForEmergency: boolean;
  averageConsultationMinutes?: number;

  // Recognition
  certifications: Certification[];
  awards: Award[];
  memberships: Membership[];
  publications: Publication[];

  // Prescription
  signature?: StoredAsset;
  stamp?: StoredAsset;

  // Compliance
  professionalIndemnity?: ProfessionalIndemnity;
  agreements: Agreements;

  // Payouts
  payoutDetails?: PayoutDetails;

  // Preferences
  communicationPreferences: CommunicationPreferences;
  preferredContactMethod?: Values<typeof CONTACT_METHODS>;

  // Platform statistics (maintained by other modules, never by the doctor)
  stats: DoctorStats;
  ratingSummary: DoctorRatingSummary;

  // Verification & administration
  verificationStatus: Values<typeof VERIFICATION_STATUSES>;
  submittedForVerificationAt?: Date;
  verificationNotes?: string;
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
  isProfilePublic: boolean;
  isFeatured: boolean;
  status: Values<typeof DOCTOR_STATUSES>;
  statusReason?: string;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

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

const time = (required = true) => ({
  type: String,
  match: [TIME_PATTERN, 'Time must be in 24-hour HH:mm format'],
  ...(required ? { required: true } : {}),
});

const year = (required = false) => ({
  type: Number,
  min: 1900,
  max: 2100,
  ...(required ? { required: true } : {}),
});

const sub = <T>(definition: Record<string, unknown>) => new Schema<T>(definition, { _id: true });

const embedded = <T>(definition: Record<string, unknown>) => new Schema<T>(definition, { _id: false });

const bounded = (max: number) => ({
  validator: (value: unknown[]) => !Array.isArray(value) || value.length <= max,
  message: `At most ${max} entries are allowed`,
});

const listOf = <T>(item: T, max: number) => ({ type: [item], default: [], validate: bounded(max) });

// ---------------------------------------------------------------------------
// Sub-schemas
// ---------------------------------------------------------------------------

const addressSchema = embedded<DoctorAddress>({
  line1: str(200, true),
  line2: str(200),
  landmark: str(200),
  city: str(100, true),
  district: str(100),
  state: str(100, true),
  postalCode: str(20, true),
  country: str(100, true),
});

const geoPointSchema = embedded<GeoPoint>({
  type: { type: String, enum: ['Point'], required: true, default: 'Point' },
  coordinates: {
    type: [Number],
    required: true,
    validate: {
      validator: (value: number[]) =>
        Array.isArray(value) &&
        value.length === 2 &&
        value[0] >= -180 && value[0] <= 180 &&
        value[1] >= -90 && value[1] <= 90,
      message: 'Coordinates must be [longitude, latitude]',
    },
  },
});

const identityDocumentSchema = sub<IdentityDocument>({
  type: oneOf(IDENTITY_DOCUMENT_TYPES, true),
  number: str(50, true),
  issuingAuthority: str(200),
  issuedOn: Date,
  expiresOn: Date,
  document: { type: storedAssetSchema },
});

const registrationSchema = sub<MedicalRegistration>({
  council: str(200, true),
  registrationNumber: { ...str(50, true), uppercase: true },
  registrationType: { ...oneOf(REGISTRATION_TYPES), default: 'permanent' },
  registrationYear: year(),
  issuedOn: Date,
  state: str(100),
  validUntil: Date,
  isPrimary: { type: Boolean, default: false },
  certificate: { type: storedAssetSchema },
  verificationStatus: { ...oneOf(VERIFICATION_STATUSES), default: 'pending' },
  verifiedAt: Date,
  verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },
});

const qualificationSchema = sub<Qualification>({
  degree: str(100, true),
  level: oneOf(QUALIFICATION_LEVELS, true),
  specialization: str(200),
  institution: str(200, true),
  university: str(200),
  country: str(100),
  yearOfCompletion: year(true),
  certificate: { type: storedAssetSchema },
  verificationStatus: { ...oneOf(VERIFICATION_STATUSES), default: 'pending' },
  verifiedAt: Date,
  verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },
});

const workExperienceSchema = sub<WorkExperience>({
  organization: str(200, true),
  designation: str(200, true),
  department: str(200),
  employmentType: oneOf(EMPLOYMENT_TYPES),
  city: str(100),
  startDate: { type: Date, required: true },
  endDate: Date,
  isCurrent: { type: Boolean, default: false },
  description: str(1000),
});

const timeSlotSchema = sub<TimeSlot>({
  dayOfWeek: oneOf(DAYS_OF_WEEK, true),
  startTime: time(),
  endTime: time(),
  consultationModes: { type: [oneOf(CONSULTATION_MODES)], default: ['in_person'] },
});

const practiceLocationSchema = sub<PracticeLocation>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization' },
  name: str(200, true),
  type: oneOf(PRACTICE_LOCATION_TYPES, true),
  address: { type: addressSchema },
  location: { type: geoPointSchema },
  phone: str(20),
  email: { ...str(254), lowercase: true },
  designationAtLocation: str(200),
  establishmentRegistrationNumber: { ...str(100), uppercase: true },
  establishmentCertificate: { type: storedAssetSchema },
  weeklySchedule: listOf(timeSlotSchema, LIMITS.weeklySlotsPerLocation),
  slotDurationMinutes: { type: Number, min: 5, max: 240 },
  maxPatientsPerSlot: { type: Number, min: 1, max: 100, default: 1 },
  inPersonFee: { type: Number, min: 0 },
  paymentMethods: { type: [oneOf(PAYMENT_METHODS)], default: [] },
  amenities: listOf(str(100), LIMITS.amenities),
  photos: listOf(storedAssetSchema, LIMITS.locationPhotos),
  isPrimary: { type: Boolean, default: false },
  isActive: { type: Boolean, default: true },
});

const consultationFeeSchema = sub<ConsultationFee>({
  mode: oneOf(CONSULTATION_MODES, true),
  amount: { type: Number, required: true, min: 0 },
  currency: { ...oneOf(CURRENCIES), default: 'INR' },
  followUpAmount: { type: Number, min: 0 },
  followUpValidityDays: { type: Number, min: 0, max: 365 },
});

const certificationSchema = sub<Certification>({
  name: str(200, true),
  issuer: str(200, true),
  credentialId: str(100),
  issuedOn: Date,
  expiresOn: Date,
  certificate: { type: storedAssetSchema },
});

const awardSchema = sub<Award>({
  title: str(200, true),
  issuer: str(200),
  year: year(),
  description: str(1000),
});

const membershipSchema = sub<Membership>({
  organization: str(200, true),
  membershipId: str(100),
  role: str(100),
  since: year(),
  validUntil: Date,
});

const publicationSchema = sub<Publication>({
  title: str(500, true),
  journal: str(200),
  publishedOn: Date,
  authors: str(1000),
  doi: str(200),
  url: str(500),
});

const socialLinkSchema = sub<SocialLink>({
  platform: str(50, true),
  url: str(500, true),
});

const payoutDetailsSchema = embedded<PayoutDetails>({
  accountHolderName: str(200),
  bankName: str(200),
  branchName: str(200),
  accountNumber: { ...str(34), select: false },
  accountType: oneOf(BANK_ACCOUNT_TYPES),
  ifscCode: { ...str(11), uppercase: true, match: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Invalid IFSC code'] },
  upiId: { ...str(100), lowercase: true },
  gstNumber: { ...str(15), uppercase: true },
  verificationStatus: { ...oneOf(VERIFICATION_STATUSES), default: 'pending' },
});

const professionalIndemnitySchema = embedded<ProfessionalIndemnity>({
  provider: str(200, true),
  policyNumber: str(100, true),
  coverageAmount: { type: Number, min: 0 },
  validFrom: Date,
  validUntil: Date,
  document: { type: storedAssetSchema },
});

const agreementsSchema = embedded<Agreements>({
  termsAcceptedAt: Date,
  privacyPolicyAcceptedAt: Date,
  telemedicineGuidelinesAcceptedAt: Date,
});

const communicationPreferencesSchema = embedded<CommunicationPreferences>({
  email: { type: Boolean, default: true },
  sms: { type: Boolean, default: true },
  whatsapp: { type: Boolean, default: false },
  phoneCall: { type: Boolean, default: true },
});

const statsSchema = embedded<DoctorStats>({
  totalConsultations: { type: Number, default: 0, min: 0 },
  totalPatients: { type: Number, default: 0, min: 0 },
});

const starCount = { type: Number, default: 0, min: 0 };

const ratingSummarySchema = embedded<DoctorRatingSummary>({
  averageRating: { type: Number, default: 0, min: 0, max: 5 },
  totalReviews: starCount,
  ratingSum: starCount,
  fiveStar: starCount,
  fourStar: starCount,
  threeStar: starCount,
  twoStar: starCount,
  oneStar: starCount,
  updatedAt: Date,
});

// ---------------------------------------------------------------------------
// Doctor profile
// ---------------------------------------------------------------------------

const DoctorProfileSchema = new Schema<IDoctorProfile>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    doctorCode: { type: String, required: true, trim: true, uppercase: true },
    slug: {
      ...str(150),
      lowercase: true,
      match: [SLUG_PATTERN, 'Slug may only contain lowercase letters, digits and single hyphens'],
    },

    // Personal
    salutation: { ...oneOf(SALUTATIONS), default: 'dr' },
    firstName: str(100, true),
    middleName: str(100),
    lastName: str(100),
    gender: oneOf(GENDERS, true),
    dateOfBirth: Date,
    nationality: str(100),
    languagesSpoken: listOf(str(50), LIMITS.languages),
    profilePhoto: { type: storedAssetSchema },
    coverPhoto: { type: storedAssetSchema },
    headline: str(200),
    bio: str(3000),

    // Contact
    phone: str(20, true),
    alternatePhone: str(20),
    whatsappNumber: str(20),
    email: { ...str(254), lowercase: true },
    address: { type: addressSchema },
    website: str(500),
    socialLinks: listOf(socialLinkSchema, LIMITS.socialLinks),

    // Identity & professional IDs
    identityDocuments: listOf(identityDocumentSchema, LIMITS.identityDocuments),
    hprId: str(30),
    registrations: listOf(registrationSchema, LIMITS.registrations),

    // Education & expertise
    systemOfMedicine: { ...oneOf(SYSTEMS_OF_MEDICINE), default: 'allopathy' },
    qualifications: listOf(qualificationSchema, LIMITS.qualifications),
    primarySpecialization: str(200, true),
    additionalSpecializations: listOf(str(200), LIMITS.specializations),
    servicesOffered: listOf(str(200), LIMITS.servicesOffered),
    conditionsTreated: listOf(str(200), LIMITS.conditionsTreated),
    patientAgeGroups: { type: [oneOf(PATIENT_AGE_GROUPS)], default: [] },

    // Experience
    practiceStartYear: year(),
    workExperience: listOf(workExperienceSchema, LIMITS.workExperience),

    // Practice & consultation
    timezone: { ...str(50), default: 'Asia/Kolkata' },
    practiceLocations: listOf(practiceLocationSchema, LIMITS.practiceLocations),
    consultationModes: { type: [oneOf(CONSULTATION_MODES)], default: ['in_person'] },
    consultationFees: listOf(consultationFeeSchema, LIMITS.consultationFees),
    homeVisitRadiusKm: { type: Number, min: 1, max: 200 },
    acceptedInsuranceProviders: listOf(str(200), LIMITS.acceptedInsuranceProviders),
    isAcceptingNewPatients: { type: Boolean, default: true },
    availableForEmergency: { type: Boolean, default: false },
    averageConsultationMinutes: { type: Number, min: 5, max: 240 },

    // Recognition
    certifications: listOf(certificationSchema, LIMITS.certifications),
    awards: listOf(awardSchema, LIMITS.awards),
    memberships: listOf(membershipSchema, LIMITS.memberships),
    publications: listOf(publicationSchema, LIMITS.publications),

    // Prescription
    signature: { type: storedAssetSchema },
    stamp: { type: storedAssetSchema },

    // Compliance
    professionalIndemnity: { type: professionalIndemnitySchema },
    agreements: { type: agreementsSchema, default: () => ({}) },

    // Payouts
    payoutDetails: { type: payoutDetailsSchema },

    // Preferences
    communicationPreferences: { type: communicationPreferencesSchema, default: () => ({}) },
    preferredContactMethod: oneOf(CONTACT_METHODS),

    // Platform statistics
    stats: { type: statsSchema, default: () => ({}) },
    ratingSummary: { type: ratingSummarySchema, default: () => ({}) },

    // Verification & administration
    verificationStatus: { ...oneOf(VERIFICATION_STATUSES), default: 'pending' },
    submittedForVerificationAt: Date,
    verificationNotes: str(2000),
    verifiedAt: Date,
    verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    isProfilePublic: { type: Boolean, default: false },
    isFeatured: { type: Boolean, default: false },
    status: { ...oneOf(DOCTOR_STATUSES), default: 'active' },
    statusReason: str(1000),
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Cross-field rules (checked on the merged document, so they hold after partial updates)
// ---------------------------------------------------------------------------

const hasEndBeforeStart = (start?: Date, end?: Date) => Boolean(start && end && end < start);

DoctorProfileSchema.pre('validate', function () {
  const currentYear = new Date().getFullYear();

  if (this.practiceStartYear && this.practiceStartYear > currentYear) {
    this.invalidate('practiceStartYear', 'Practice start year cannot be in the future');
  }

  if (this.registrations.filter((r) => r.isPrimary).length > 1) {
    this.invalidate('registrations', 'Only one medical registration can be marked as primary');
  }

  this.qualifications.forEach((q, i) => {
    if (q.yearOfCompletion > currentYear) {
      this.invalidate(`qualifications.${i}.yearOfCompletion`, 'Year of completion cannot be in the future');
    }
  });

  this.workExperience.forEach((w, i) => {
    if (w.isCurrent && w.endDate) {
      this.invalidate(`workExperience.${i}.endDate`, 'A current position cannot have an end date');
    }
    if (hasEndBeforeStart(w.startDate, w.endDate)) {
      this.invalidate(`workExperience.${i}.endDate`, 'End date cannot be before start date');
    }
  });

  if (this.practiceLocations.filter((p) => p.isPrimary).length > 1) {
    this.invalidate('practiceLocations', 'Only one practice location can be marked as primary');
  }

  this.practiceLocations.forEach((location, li) => {
    if (location.type !== 'online_only' && !location.address) {
      this.invalidate(`practiceLocations.${li}.address`, 'Address is required for a physical practice location');
    }
    if (location.type === 'online_only' && location.inPersonFee != null) {
      this.invalidate(`practiceLocations.${li}.inPersonFee`, 'An online-only location cannot have an in-person fee');
    }

    const slotsByDay = new Map<string, Array<[string, string]>>();
    location.weeklySchedule.forEach((slot, si) => {
      // Malformed times are already reported by the field's own HH:mm check.
      if (!TIME_PATTERN.test(slot.startTime) || !TIME_PATTERN.test(slot.endTime)) return;
      if (slot.startTime >= slot.endTime) {
        this.invalidate(
          `practiceLocations.${li}.weeklySchedule.${si}.endTime`,
          'End time must be after start time',
        );
        return;
      }
      const daySlots = slotsByDay.get(slot.dayOfWeek) ?? [];
      if (daySlots.some(([start, end]) => slot.startTime < end && start < slot.endTime)) {
        this.invalidate(
          `practiceLocations.${li}.weeklySchedule.${si}`,
          `Overlapping time slots on ${slot.dayOfWeek}`,
        );
      }
      daySlots.push([slot.startTime, slot.endTime]);
      slotsByDay.set(slot.dayOfWeek, daySlots);
    });
  });

  const feeModes = this.consultationFees.map((fee) => fee.mode);
  if (new Set(feeModes).size !== feeModes.length) {
    this.invalidate('consultationFees', 'Each consultation mode can only have one fee');
  }
  feeModes.forEach((mode, i) => {
    if (!this.consultationModes.includes(mode)) {
      this.invalidate(`consultationFees.${i}.mode`, `"${mode}" is not one of the offered consultation modes`);
    }
  });

  if (this.consultationModes.includes('home_visit') && this.homeVisitRadiusKm == null) {
    this.invalidate('homeVisitRadiusKm', 'Home visit radius is required when home visits are offered');
  }

  if (hasEndBeforeStart(this.professionalIndemnity?.validFrom, this.professionalIndemnity?.validUntil)) {
    this.invalidate('professionalIndemnity.validUntil', 'Policy end date cannot be before start date');
  }

  if (this.status !== 'active' && !this.statusReason) {
    this.invalidate('statusReason', `A reason is required when the profile is ${this.status}`);
  }

  this.identityDocuments.forEach((doc, i) => {
    if (hasEndBeforeStart(doc.issuedOn, doc.expiresOn)) {
      this.invalidate(`identityDocuments.${i}.expiresOn`, 'Expiry date cannot be before issue date');
    }
  });
  this.certifications.forEach((cert, i) => {
    if (hasEndBeforeStart(cert.issuedOn, cert.expiresOn)) {
      this.invalidate(`certifications.${i}.expiresOn`, 'Expiry date cannot be before issue date');
    }
  });

  if (this.verificationStatus === 'verified' && !this.registrations.some((r) => r.verificationStatus === 'verified')) {
    this.invalidate('verificationStatus', 'A doctor can only be verified after at least one medical registration is verified');
  }
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

DoctorProfileSchema.index({ userId: 1 }, { unique: true });
DoctorProfileSchema.index({ doctorCode: 1 }, { unique: true });
DoctorProfileSchema.index(
  { slug: 1 },
  { unique: true, partialFilterExpression: { slug: { $type: 'string' } } },
);
DoctorProfileSchema.index(
  { hprId: 1 },
  { unique: true, partialFilterExpression: { hprId: { $type: 'string' } } },
);
// The same council registration number cannot belong to two doctors.
DoctorProfileSchema.index(
  { 'registrations.council': 1, 'registrations.registrationNumber': 1 },
  { unique: true, partialFilterExpression: { 'registrations.registrationNumber': { $type: 'string' } } },
);
DoctorProfileSchema.index({ phone: 1 });
DoctorProfileSchema.index({ status: 1, verificationStatus: 1, createdAt: -1 });
// Public doctor search: by specialization and city.
DoctorProfileSchema.index({ isProfilePublic: 1, status: 1, primarySpecialization: 1 });
DoctorProfileSchema.index({ isFeatured: 1, isProfilePublic: 1 });
// Top-rated doctors.
DoctorProfileSchema.index({ isProfilePublic: 1, status: 1, 'ratingSummary.averageRating': -1, 'ratingSummary.totalReviews': -1 });
DoctorProfileSchema.index({ 'practiceLocations.address.city': 1, primarySpecialization: 1 });
DoctorProfileSchema.index({ 'practiceLocations.location': '2dsphere' });
// Doctors practising at an organization.
DoctorProfileSchema.index({ 'practiceLocations.organizationId': 1 });

export const DoctorProfile: Model<IDoctorProfile> =
  mongoose.models.DoctorProfile || mongoose.model<IDoctorProfile>('DoctorProfile', DoctorProfileSchema);
