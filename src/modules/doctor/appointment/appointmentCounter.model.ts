import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Atomic counters, e.g. the clinic queue token for one doctor at one organization on one day.
 * `$inc` on a single document is atomic, so two simultaneous confirmations never get the
 * same token (counting existing appointments would race).
 */
interface IAppointmentCounter {
  _id: string;
  seq: number;
}

const AppointmentCounterSchema = new Schema<IAppointmentCounter>(
  { _id: { type: String, required: true }, seq: { type: Number, default: 0 } },
  { versionKey: false },
);

export const AppointmentCounter: Model<IAppointmentCounter> =
  mongoose.models.AppointmentCounter ||
  mongoose.model<IAppointmentCounter>('AppointmentCounter', AppointmentCounterSchema);

/** Next value of a counter, starting at 1. */
export async function nextCounterValue(key: string): Promise<number> {
  const counter = await AppointmentCounter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return counter!.seq;
}
