import mongoose from 'mongoose';

export const WORK_MODES = ['Office', 'Site', 'Field Visit'] as const;

const geo = new mongoose.Schema({ lat: Number, lng: Number, accuracy: Number }, { _id: false });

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
