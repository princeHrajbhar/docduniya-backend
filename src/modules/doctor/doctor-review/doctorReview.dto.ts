import type { Types } from 'mongoose';
import type { IDoctorReview } from './doctorReview.model.js';
import type { DoctorRatingSummary, PopulatedDoctor, PopulatedPatient } from './doctorReview.types.js';

const isPopulated = <T extends { _id: Types.ObjectId }>(value: unknown): value is T =>
  Boolean(value && typeof value === 'object' && '_id' in value && !('_bsontype' in value));

const idOf = (value: unknown): string | null => {
  if (!value) return null;
  return isPopulated(value) ? String(value._id) : String(value);
};

function doctorName(doctor: PopulatedDoctor): string {
  const title = doctor.salutation ? `${doctor.salutation.charAt(0).toUpperCase()}${doctor.salutation.slice(1)}.` : '';
  return [title, doctor.firstName, doctor.middleName, doctor.lastName].filter(Boolean).join(' ');
}

/** Patients are shown publicly as "Prince R." to protect their privacy. */
function patientShortName(patient: PopulatedPatient): string {
  const initial = patient.lastName ? ` ${patient.lastName.charAt(0).toUpperCase()}.` : '';
  return `${patient.firstName ?? 'Patient'}${initial}`;
}

function doctorSummary(value: unknown) {
  if (!isPopulated<PopulatedDoctor>(value)) return { id: idOf(value) };
  return {
    id: String(value._id),
    displayName: doctorName(value),
    primarySpecialization: value.primarySpecialization ?? null,
    doctorCode: value.doctorCode ?? null,
    slug: value.slug ?? null,
  };
}

const patientOf = (review: IDoctorReview): unknown => review.patientId;

/** How the patient appears to everyone except admins; respects `isAnonymous`. */
function publicReviewer(review: IDoctorReview) {
  if (review.isAnonymous) return { displayName: 'Anonymous patient', isAnonymous: true };
  return {
    displayName: isPopulated<PopulatedPatient>(patientOf(review)) ? patientShortName(patientOf(review) as PopulatedPatient) : 'Patient',
    isAnonymous: false,
  };
}

function content(review: IDoctorReview) {
  return {
    id: String(review._id),
    rating: review.rating,
    comment: review.comment ?? null,
    visitDate: review.visitDate ?? null,
    consultationMode: review.consultationMode ?? null,
    isVerifiedVisit: review.isVerifiedVisit,
    doctorReply: review.doctorReply
      ? { text: review.doctorReply.text, repliedAt: review.doctorReply.repliedAt, updatedAt: review.doctorReply.updatedAt ?? null }
      : null,
    createdAt: review.createdAt,
    editedAt: review.editedAt ?? null,
  };
}

/** Rating summary as stored on the doctor profile (calculated by MongoDB). */
export function toRatingSummary(summary?: Partial<DoctorRatingSummary> | null) {
  return {
    averageRating: summary?.averageRating ?? 0,
    totalReviews: summary?.totalReviews ?? 0,
    fiveStar: summary?.fiveStar ?? 0,
    fourStar: summary?.fourStar ?? 0,
    threeStar: summary?.threeStar ?? 0,
    twoStar: summary?.twoStar ?? 0,
    oneStar: summary?.oneStar ?? 0,
    updatedAt: summary?.updatedAt ?? null,
  };
}

/** A review in a doctor's public list (any signed-in user). */
export function toPublicReview(review: IDoctorReview) {
  return { ...content(review), doctorId: idOf(review.doctorId), reviewer: publicReviewer(review) };
}

/** A review as seen by the doctor it is about: anonymity respected, moderation visible. */
export function toReceivedReview(review: IDoctorReview) {
  return {
    ...toPublicReview(review),
    status: review.status,
    moderationReason: review.moderationReason ?? null,
  };
}

/** A review as seen by the patient who wrote it. */
export function toOwnReview(review: IDoctorReview) {
  return {
    ...content(review),
    doctor: doctorSummary(review.doctorId),
    isAnonymous: review.isAnonymous,
    status: review.status,
    moderationReason: review.moderationReason ?? null,
    updatedAt: review.updatedAt,
  };
}

/** Full record for admins, including the real patient behind anonymous reviews. */
export function toAdminReview(review: IDoctorReview) {
  const patient: unknown = review.patientId;
  return {
    ...content(review),
    doctor: doctorSummary(review.doctorId),
    reviewer: {
      userId: idOf(review.reviewerUserId),
      patientId: idOf(patient),
      displayName: isPopulated<PopulatedPatient>(patient) ? [patient.firstName, patient.lastName].filter(Boolean).join(' ') : null,
      isAnonymous: review.isAnonymous,
    },
    status: review.status,
    moderationReason: review.moderationReason ?? null,
    moderatedBy: idOf(review.moderatedBy),
    moderatedAt: review.moderatedAt ?? null,
    updatedAt: review.updatedAt,
  };
}
