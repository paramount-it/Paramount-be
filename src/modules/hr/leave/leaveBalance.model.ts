import mongoose from 'mongoose';

export const LEAVE_TYPES = ['CL', 'SL'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export const LEAVE_ENTITLEMENT: Record<LeaveType, number> = { CL: 12, SL: 7 };

const bucket = { entitled: { type: Number, default: 0 }, used: { type: Number, default: 0 } };

const leaveBalanceSchema = new mongoose.Schema(
  {
    employee: { type: String, required: true },
    year: { type: Number, required: true },
    CL: bucket,
    SL: bucket,
  },
  { timestamps: true },
);
leaveBalanceSchema.index({ employee: 1, year: 1 }, { unique: true });

export const LeaveBalance = mongoose.model('LeaveBalance', leaveBalanceSchema, 'leave_balances');
