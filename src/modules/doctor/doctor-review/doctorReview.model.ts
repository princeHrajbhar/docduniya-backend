import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import { CONSULTATION_MODES } from '../doctor-profile/doctorProfile.model.js';

// ---------------------------------------------------------------------------
// Allowed values
// ---------------------------------------------------------------------------

export const MIN_RATING = 1;
export const MAX_RATING = 5;

/**
 * published: visible on the doctor's profile
 * hidden:    temporarily hidden by an admin (e.g. while a report is checked)
 * removed:   taken down by an admin for breaking review rules
 */
export const REVIEW_STATUSES = ['published', 'hidden', 'removed'] as const;

export const COMMENT_MAX_LENGTH = 2000;
export const REPLY_MAX_LENGTH = 1000;

type Values<T extends readonly unknown[]> = T[number];

// ---------------------------------------------------------------------------
// TypeScript shapes
// ---------------------------------------------------------------------------

export interface DoctorReply {
  text: string;
  repliedAt: Date;
  updatedAt?: Date;
}

export interface IDoctorReview extends Document {
  // Who reviewed whom (only patients write reviews)
  /** The doctor being reviewed. */
  doctorId: Types.ObjectId;
  /** The patient who wrote the review. */
  patientId: Types.ObjectId;
  /** Account that wrote the review; used for ownership checks. */
  reviewerUserId: Types.ObjectId;

  // The visit being reviewed
  /** Future appointments module; links the review to a real consultation. */
  appointmentId?: Types.ObjectId;
  visitDate?: Date;
  consultationMode?: Values<typeof CONSULTATION_MODES>;
  /** True when the review is backed by a completed appointment. */
  isVerifiedVisit: boolean;

  // The review itself
  rating: number;
  comment?: string;
  isAnonymous: boolean;
  editedAt?: Date;

  // Doctor's public response
  doctorReply?: DoctorReply;

  // Moderation
  status: Values<typeof REVIEW_STATUSES>;
  moderationReason?: string;
  moderatedBy?: Types.ObjectId;
  moderatedAt?: Date;

  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const doctorReplySchema = new Schema<DoctorReply>(
  {
    text: { type: String, required: true, trim: true, minlength: 1, maxlength: REPLY_MAX_LENGTH },
    repliedAt: { type: Date, required: true, default: () => new Date() },
    updatedAt: Date,
  },
  { _id: false },
);

const DoctorReviewSchema = new Schema<IDoctorReview>(
  {
    // Who reviewed whom
    doctorId: { type: Schema.Types.ObjectId, ref: 'DoctorProfile', required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'PatientProfile', required: true },
    reviewerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    // The visit being reviewed
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    visitDate: Date,
    consultationMode: { type: String, enum: CONSULTATION_MODES as unknown as string[] },
    isVerifiedVisit: { type: Boolean, default: false },

    // The review itself
    rating: {
      type: Number,
      required: true,
      min: [MIN_RATING, `Rating must be at least ${MIN_RATING} star`],
      max: [MAX_RATING, `Rating cannot be more than ${MAX_RATING} stars`],
      validate: { validator: Number.isInteger, message: 'Rating must be a whole number of stars' },
    },
    comment: { type: String, trim: true, maxlength: COMMENT_MAX_LENGTH },
    isAnonymous: { type: Boolean, default: false },
    editedAt: Date,

    // Doctor's public response
    doctorReply: { type: doctorReplySchema },

    // Moderation
    status: { type: String, enum: REVIEW_STATUSES as unknown as string[], default: 'published' },
    moderationReason: { type: String, trim: true, maxlength: 1000 },
    moderatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    moderatedAt: Date,
  },
  { timestamps: true, optimisticConcurrency: true },
);

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

DoctorReviewSchema.pre('validate', function () {
  if (this.visitDate && this.visitDate.getTime() > Date.now()) {
    this.invalidate('visitDate', 'Visit date cannot be in the future');
  }
  if (this.isVerifiedVisit && !this.appointmentId) {
    this.invalidate('isVerifiedVisit', 'A verified visit must be linked to an appointment');
  }
  if (this.status !== 'published' && !this.moderationReason) {
    this.invalidate('moderationReason', `A reason is required when a review is ${this.status}`);
  }
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

// One review per patient per doctor (the patient edits it instead of posting again).
DoctorReviewSchema.index({ doctorId: 1, patientId: 1 }, { unique: true });
// One review per appointment, once appointments exist.
DoctorReviewSchema.index(
  { appointmentId: 1 },
  { unique: true, partialFilterExpression: { appointmentId: { $type: 'objectId' } } },
);
// Doctor's public review list (newest first) and rating summary.
DoctorReviewSchema.index({ doctorId: 1, status: 1, createdAt: -1 });
DoctorReviewSchema.index({ doctorId: 1, status: 1, rating: -1 });
// "My reviews" for a patient; moderation queue for admins.
DoctorReviewSchema.index({ reviewerUserId: 1, createdAt: -1 });
DoctorReviewSchema.index({ status: 1, createdAt: -1 });
// Cleanup when a patient profile is deleted.
DoctorReviewSchema.index({ patientId: 1 });

export const DoctorReview: Model<IDoctorReview> =
  mongoose.models.DoctorReview || mongoose.model<IDoctorReview>('DoctorReview', DoctorReviewSchema);
