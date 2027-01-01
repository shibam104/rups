import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true,
    },
    seq: {
      type: Number,
      required: true,
      default: 0,
    },
  },
  {
    versionKey: false,
  }
);

export const Counter =
  mongoose.models.Counter || mongoose.model('Counter', counterSchema, 'counters');

export async function nextOrderNumber(date = new Date(), dbSession = null) {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const datePart = `${yyyy}${mm}${dd}`;
  const key = `order_${datePart}`;

  const doc = await Counter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', ...(dbSession ? { session: dbSession } : {}) }
  ).lean();

  const padded = String(doc.seq).padStart(5, '0');
  return `ORD-${datePart}-${padded}`;
}
