import { AppError, ErrorCode } from '../../../errors/AppError.js';
import { DoctorProfile, type IDoctorProfile } from '../doctor-profile/doctorProfile.model.js';
import { Organization } from '../doctor-organization/organization.model.js';
import { DoctorAvailability } from '../doctor-availability/doctorAvailability.model.js';
import type { DirectoryQuery } from './doctorDirectory.validation.js';

export interface DirectoryClinic {
  id: string;
  name: string;
  city?: string;
}

/** Who may be shown to anonymous visitors: verified, active, and public by the doctor's own choice. */
const LISTED = { status: 'active', verificationStatus: 'verified', isProfilePublic: true } as const;

/** Only what the public view needs; contact, registration and payout data are never loaded. */
const PUBLIC_FIELDS =
  'slug salutation firstName middleName lastName bio primarySpecialization additionalSpecializations '
  + 'qualifications practiceStartYear languagesSpoken ratingSummary consultationModes consultationFees '
  + 'isAcceptingNewPatients profilePhoto';

export class DoctorDirectoryService {
  async list(query: DirectoryQuery) {
    const and: Record<string, unknown>[] = [];
    if (query.search) {
      // Every word must match somewhere, so "asha sharma" finds a first + last name.
      for (const word of query.search.split(/\s+/).filter(Boolean)) {
        const match = new RegExp(escapeRegExp(word), 'i');
        and.push({
          $or: [{ firstName: match }, { lastName: match }, { primarySpecialization: match }, { additionalSpecializations: match }],
        });
      }
    }
    if (query.specialization) {
      const match = new RegExp(escapeRegExp(query.specialization), 'i');
      and.push({ $or: [{ primarySpecialization: match }, { additionalSpecializations: match }] });
    }
    if (query.city) {
      const city = new RegExp(`^${escapeRegExp(query.city)}$`, 'i');
      const organizations = await Organization.find({ status: 'active', verificationStatus: 'verified', 'address.city': city }).distinct('_id');
      const scheduled = await DoctorAvailability.distinct('doctorId', { status: 'active', organizationId: { $in: organizations } });
      and.push({ $or: [{ _id: { $in: scheduled } }, { 'practiceLocations.address.city': city }] });
    }

    const filter = {
      ...LISTED,
      ...(query.mode ? { consultationModes: query.mode } : {}),
      ...(and.length ? { $and: and } : {}),
    };

    const [doctors, total] = await Promise.all([
      DoctorProfile.find(filter)
        .select(PUBLIC_FIELDS)
        .sort({ 'ratingSummary.averageRating': -1, 'ratingSummary.totalReviews': -1, _id: 1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      DoctorProfile.countDocuments(filter),
    ]);

    return { total, rows: await this.withClinics(doctors) };
  }

  async get(doctorId: string) {
    const doctor = await DoctorProfile.findOne({ _id: doctorId, ...LISTED }).select(PUBLIC_FIELDS).exec();
    if (!doctor) throw new AppError('Doctor not found', 404, ErrorCode.BAD_REQUEST);
    const [row] = await this.withClinics([doctor]);
    return row;
  }

  /** Verified organizations where each doctor has an active schedule, i.e. can be booked. */
  private async withClinics(doctors: IDoctorProfile[]) {
    const schedules = await DoctorAvailability.find({ status: 'active', doctorId: { $in: doctors.map((d) => d._id) } })
      .select('doctorId organizationId')
      .lean();
    const organizations = await Organization.find({
      _id: { $in: schedules.map((s) => s.organizationId) },
      status: 'active',
      verificationStatus: 'verified',
    })
      .select('name address.city')
      .lean();
    const byId = new Map(organizations.map((o) => [String(o._id), { id: String(o._id), name: o.name, city: o.address?.city }]));

    return doctors.map((doctor) => {
      const ids = new Set(
        schedules.filter((s) => String(s.doctorId) === String(doctor._id)).map((s) => String(s.organizationId)),
      );
      const clinics: DirectoryClinic[] = [...ids].flatMap((id) => byId.get(id) ?? []);
      return { doctor, clinics };
    });
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
