import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { storedAssetSchema, type StoredAsset } from '../../file-manager/index.js';
import { DAYS_OF_WEEK, VERIFICATION_STATUSES } from '../doctor-profile/doctorProfile.model.js';

/**
 * Organization: the hospital / clinic / centre where patients go for their appointment.
 * Doctors join through `OrganizationMembership` (request or invitation, accepted by both sides).
 */

// ---------------------------------------------------------------------------
// Allowed values
// ---------------------------------------------------------------------------

export const ORGANIZATION_TYPES = [
  'hospital',
  'multi_speciality_hospital',
  'clinic',
  'polyclinic',
  'nursing_home',
  'diagnostic_centre',
  'dental_clinic',
  'eye_hospital',
  'maternity_home',
  'rehabilitation_centre',
  'ayush_centre',
  'telemedicine_provider',
  'other',
] as const;

export const OWNERSHIP_TYPES = ['private', 'government', 'trust', 'ngo', 'corporate', 'partnership', 'other'] as const;

export const ORGANIZATION_STATUSES = ['active', 'inactive', 'suspended'] as const;

export const MANAGER_ROLES = ['owner', 'manager'] as const;

export const ACCREDITATION_BODIES = ['NABH', 'NABL', 'JCI', 'ISO', 'other'] as const;

/** Lower-case words joined by single hyphens, e.g. "city-heart-hospital-delhi". */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 24-hour clock time, e.g. "09:30". */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const LIMITS = {
  photos: 20,
  specialties: 50,
  services: 100,
  facilities: 50,
  departments: 50,
  operatingHours: 50,
  accreditations: 20,
  managers: 20,
  languages: 15,
} as const;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface OrganizationAddress {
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

export interface OperatingHours {
  dayOfWeek: Values<typeof DAYS_OF_WEEK>;
  openTime: string;
  closeTime: string;
}

export interface Department {
  name: string;
  description?: string;
  floor?: string;
  phone?: string;
}

export interface Accreditation {
  body: Values<typeof ACCREDITATION_BODIES>;
  name?: string;
  certificateNumber?: string;
  validFrom?: Date;
  validUntil?: Date;
  certificate?: StoredAsset;
}

export interface Registration {
  /** Clinical Establishments Act (or state equivalent) registration number. */
  establishmentRegistrationNumber?: string;
  registrationAuthority?: string;
  registeredOn?: Date;
  validUntil?: Date;
  certificate?: StoredAsset;
  gstNumber?: string;
  panNumber?: string;
}

export interface Manager {
  userId: Types.ObjectId;
  role: Values<typeof MANAGER_ROLES>;
  addedAt: Date;
  addedBy?: Types.ObjectId;
}

export interface OrganizationStats {
  /** Doctors with an active membership; maintained atomically by the membership module. */
  activeDoctors: number;
}

export interface IOrganization extends Document {
  organizationCode: string;
  slug?: string;

  // Identity
  name: string;
  type: Values<typeof ORGANIZATION_TYPES>;
  ownershipType?: Values<typeof OWNERSHIP_TYPES>;
  tagline?: string;
  description?: string;
  establishedYear?: number;
  logo?: StoredAsset;
  coverPhoto?: StoredAsset;
  photos: StoredAsset[];

  // Contact
  phone: string;
  alternatePhone?: string;
  emergencyPhone?: string;
  email?: string;
  website?: string;

  // Where patients go
  address: OrganizationAddress;
  location?: GeoPoint;
  directions?: string;

  // What it offers
  specialties: string[];
  services: string[];
  facilities: string[];
  departments: Department[];
  languagesSpoken: string[];
  bedCount?: number;
  icuBedCount?: number;

  // When it is open
  timezone: string;
  operatingHours: OperatingHours[];
  isOpen24x7: boolean;
  hasEmergencyServices: boolean;

  // Legal
  registration?: Registration;
  accreditations: Accreditation[];

  // Who runs it on the platform
  ownerUserId: Types.ObjectId;
  managers: Manager[];

  // Doctor membership
  /** When false, doctors cannot send join requests (invitations still work). */
  isAcceptingJoinRequests: boolean;
  stats: OrganizationStats;

  // Verification & administration
  verificationStatus: Values<typeof VERIFICATION_STATUSES>;
  /** When the owner last asked an admin to verify the organization. */
  submittedForVerificationAt?: Date;
  verificationNotes?: string;
  verifiedAt?: Date;
  verifiedBy?: Types.ObjectId;
  /** Shown in doctor/patient search. */
  isListed: boolean;
  status: Values<typeof ORGANIZATION_STATUSES>;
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

const addressSchema = embedded<OrganizationAddress>({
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

const operatingHoursSchema = sub<OperatingHours>({
  dayOfWeek: oneOf(DAYS_OF_WEEK, true),
  openTime: { type: String, required: true, match: [TIME_PATTERN, 'Time must be in 24-hour HH:mm format'] },
  closeTime: { type: String, required: true, match: [TIME_PATTERN, 'Time must be in 24-hour HH:mm format'] },
});

const departmentSchema = sub<Department>({
  name: str(200, true),
  description: str(1000),
  floor: str(50),
  phone: str(20),
});

const accreditationSchema = sub<Accreditation>({
  body: oneOf(ACCREDITATION_BODIES, true),
  name: str(200),
  certificateNumber: str(100),
  validFrom: Date,
  validUntil: Date,
  certificate: { type: storedAssetSchema },
});

const registrationSchema = embedded<Registration>({
  establishmentRegistrationNumber: { ...str(100), uppercase: true },
  registrationAuthority: str(200),
  registeredOn: Date,
  validUntil: Date,
  certificate: { type: storedAssetSchema },
  gstNumber: { ...str(15), uppercase: true, match: [/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/, 'Invalid GST number'] },
  panNumber: { ...str(10), uppercase: true, match: [/^[A-Z]{5}\d{4}[A-Z]$/, 'Invalid PAN'] },
});

const managerSchema = sub<Manager>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  role: { ...oneOf(MANAGER_ROLES), default: 'manager' },
  addedAt: { type: Date, required: true, default: () => new Date() },
  addedBy: { type: Schema.Types.ObjectId, ref: 'User' },
});

const statsSchema = embedded<OrganizationStats>({
  activeDoctors: { type: Number, default: 0, min: 0 },
});

// ---------------------------------------------------------------------------
// Organization
// ---------------------------------------------------------------------------

const OrganizationSchema = new Schema<IOrganization>(
  {
    organizationCode: { type: String, required: true, trim: true, uppercase: true },
    slug: {
      ...str(150),
      lowercase: true,
      match: [SLUG_PATTERN, 'Slug may only contain lowercase letters, digits and single hyphens'],
    },

    // Identity
    name: str(200, true),
    type: oneOf(ORGANIZATION_TYPES, true),
    ownershipType: oneOf(OWNERSHIP_TYPES),
    tagline: str(200),
    description: str(5000),
    establishedYear: { type: Number, min: 1800, max: 2100 },
    logo: { type: storedAssetSchema },
    coverPhoto: { type: storedAssetSchema },
    photos: listOf(storedAssetSchema, LIMITS.photos),

    // Contact
    phone: str(20, true),
    alternatePhone: str(20),
    emergencyPhone: str(20),
    email: { ...str(254), lowercase: true },
    website: str(500),

    // Where patients go
    address: { type: addressSchema, required: true },
    location: { type: geoPointSchema },
    directions: str(1000),

    // What it offers
    specialties: listOf(str(200), LIMITS.specialties),
    services: listOf(str(200), LIMITS.services),
    facilities: listOf(str(100), LIMITS.facilities),
    departments: listOf(departmentSchema, LIMITS.departments),
    languagesSpoken: listOf(str(50), LIMITS.languages),
    bedCount: { type: Number, min: 0 },
    icuBedCount: { type: Number, min: 0 },

    // When it is open
    timezone: { ...str(50), default: 'Asia/Kolkata' },
    operatingHours: listOf(operatingHoursSchema, LIMITS.operatingHours),
    isOpen24x7: { type: Boolean, default: false },
    hasEmergencyServices: { type: Boolean, default: false },

    // Legal
    registration: { type: registrationSchema },
    accreditations: listOf(accreditationSchema, LIMITS.accreditations),

    // Who runs it
    ownerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    managers: listOf(managerSchema, LIMITS.managers),

    // Doctor membership
    isAcceptingJoinRequests: { type: Boolean, default: true },
    stats: { type: statsSchema, default: () => ({}) },

    // Verification & administration
    verificationStatus: { ...oneOf(VERIFICATION_STATUSES), default: 'pending' },
    submittedForVerificationAt: Date,
    verificationNotes: str(2000),
    verifiedAt: Date,
    verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    isListed: { type: Boolean, default: false },
    status: { ...oneOf(ORGANIZATION_STATUSES), default: 'active' },
    statusReason: str(1000),
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Cross-field rules
// ---------------------------------------------------------------------------

OrganizationSchema.pre('validate', function () {
  const currentYear = new Date().getFullYear();
  if (this.establishedYear && this.establishedYear > currentYear) {
    this.invalidate('establishedYear', 'Established year cannot be in the future');
  }

  // Opening hours: valid ranges, no overlaps on the same day.
  const byDay = new Map<string, Array<[string, string]>>();
  this.operatingHours.forEach((slot, i) => {
    if (!TIME_PATTERN.test(slot.openTime) || !TIME_PATTERN.test(slot.closeTime)) return;
    if (slot.openTime >= slot.closeTime) {
      this.invalidate(`operatingHours.${i}.closeTime`, 'Closing time must be after opening time');
      return;
    }
    const day = byDay.get(slot.dayOfWeek) ?? [];
    if (day.some(([open, close]) => slot.openTime < close && open < slot.closeTime)) {
      this.invalidate(`operatingHours.${i}`, `Overlapping opening hours on ${slot.dayOfWeek}`);
    }
    day.push([slot.openTime, slot.closeTime]);
    byDay.set(slot.dayOfWeek, day);
  });
  if (this.isOpen24x7 && this.operatingHours.length > 0) {
    this.invalidate('operatingHours', 'An organization open 24x7 does not need opening hours');
  }

  if (this.icuBedCount != null && this.bedCount != null && this.icuBedCount > this.bedCount) {
    this.invalidate('icuBedCount', 'ICU beds cannot exceed total beds');
  }

  // Managers: unique users; the owner is listed exactly once, as owner.
  const managerIds = this.managers.map((m) => String(m.userId));
  if (new Set(managerIds).size !== managerIds.length) {
    this.invalidate('managers', 'A user can only be listed once as a manager');
  }
  const owners = this.managers.filter((m) => m.role === 'owner');
  if (owners.length !== 1 || String(owners[0].userId) !== String(this.ownerUserId)) {
    this.invalidate('managers', 'The owner must appear exactly once in managers with role "owner"');
  }

  // A missing name is reported by the field's own `required` check.
  const names = this.departments.filter((d) => d.name).map((d) => d.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) {
    this.invalidate('departments', 'Department names must be unique');
  }

  this.accreditations.forEach((a, i) => {
    if (a.validFrom && a.validUntil && a.validUntil < a.validFrom) {
      this.invalidate(`accreditations.${i}.validUntil`, 'Accreditation cannot end before it starts');
    }
  });

  if (this.verificationStatus === 'verified' && !this.registration?.establishmentRegistrationNumber) {
    this.invalidate('verificationStatus', 'An organization can only be verified with an establishment registration number');
  }
  if (this.isListed && (this.status !== 'active' || this.verificationStatus !== 'verified')) {
    this.invalidate('isListed', 'Only active, verified organizations can be listed in search');
  }
  if (this.status !== 'active' && !this.statusReason) {
    this.invalidate('statusReason', `A reason is required when the organization is ${this.status}`);
  }
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

OrganizationSchema.index({ organizationCode: 1 }, { unique: true });
OrganizationSchema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } });
OrganizationSchema.index(
  { 'registration.establishmentRegistrationNumber': 1 },
  { unique: true, partialFilterExpression: { 'registration.establishmentRegistrationNumber': { $type: 'string' } } },
);
// Doctors and patients find organizations by name, speciality and city.
OrganizationSchema.index(
  { name: 'text', specialties: 'text', services: 'text', 'address.city': 'text' },
  { weights: { name: 10, specialties: 5, 'address.city': 3, services: 1 }, name: 'organization_search' },
);
OrganizationSchema.index({ isListed: 1, status: 1, 'address.city': 1, type: 1 });
OrganizationSchema.index({ location: '2dsphere' });
// "Organizations I manage".
OrganizationSchema.index({ ownerUserId: 1 });
OrganizationSchema.index({ 'managers.userId': 1 });
OrganizationSchema.index({ status: 1, verificationStatus: 1, createdAt: -1 });

export const Organization: Model<IOrganization> =
  mongoose.models.Organization || mongoose.model<IOrganization>('Organization', OrganizationSchema);
