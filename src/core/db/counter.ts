import mongoose, { type ClientSession } from 'mongoose';

const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false });
export const Counter = mongoose.model('Counter', counterSchema, 'counters');

/** Atomically allocates the next human-readable code, e.g. nextCode('PTW') -> "PTW-0001". */
export async function nextCode(prefix: string, session?: ClientSession, width = 4): Promise<string> {
  const doc = await Counter.findOneAndUpdate({ _id: prefix }, { $inc: { seq: 1 } }, { upsert: true, new: true, session });
  return `${prefix}-${String(doc!.seq).padStart(width, '0')}`;
}

/** Makes sure future codes do not collide with seeded ones like "PTW-08". */
export async function bumpCounterTo(prefix: string, seq: number): Promise<void> {
  await Counter.updateOne({ _id: prefix }, { $max: { seq } }, { upsert: true });
}
