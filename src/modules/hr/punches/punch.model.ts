import mongoose from 'mongoose';
import { GEO_STATUSES, REVIEW_STATUSES } from './geofence.js';

export const WORK_MODES = ['Office', 'Site', 'Field Visit'] as const;
/** Why the device gave no position at punch time. */
export const LOCATION_ERRORS = ['denied', 'unavailable', 'timeout', 'unsupported'] as const;

export const geo = new mongoose.Schema({ lat: Number, lng: Number, accuracy: Number, mocked: Boolean }, { _id: false });
/** Result of the punch-in location check against the employee's allowed sites. */
export const geoCheck = new mongoose.Schema(
  { status: { type: String, enum: GEO_STATUSES }, site: String, distanceM: Number, radiusM: Number },
  { _id: false },
);

const punchSchema = new mongoose.Schema(
  {
    employeeId: { type: String, required: true },
    employee: { type: String, required: true },
    date: { type: String, required: true },
    mode: { type: String, enum: WORK_MODES, required: true },
    site: String,
    in: { type: String, required: true },
    out: String,
    inAt: { type: Date, required: true },
    outAt: Date,
    inLoc: geo,
    outLoc: geo,
    inLocError: { type: String, enum: LOCATION_ERRORS },
    outLocError: { type: String, enum: LOCATION_ERRORS },
    inAddress: String,
    outAddress: String,
    inCheck: geoCheck,
    outCheck: geoCheck,
    /** Set when a location check flagged the punch; HR approves or rejects it. */
    review: { type: String, enum: REVIEW_STATUSES },
    reviewNote: String,
    reviewedBy: String,
    reviewedAt: Date,
    late: Boolean,
    ip: String,
  },
  { timestamps: true },
);
punchSchema.index({ employeeId: 1, date: 1 }, { unique: true });
punchSchema.set('toJSON', {
  transform: (_d, r: Record<string, any>) => {
    delete r._id;
    delete r.__v;
    return r;
  },
});

export const Punch = mongoose.model('Punch', punchSchema, 'punches');
