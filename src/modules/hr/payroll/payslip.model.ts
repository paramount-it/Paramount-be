import mongoose from 'mongoose';

export const PAYSLIP_STATUSES = ['Draft', 'Processed', 'Paid'] as const;

const claimSnapshot = new mongoose.Schema(
  { id: String, kind: String, date: String, title: String, detail: String, amount: Number },
  { _id: false },
);

/** One per employee per month. Holds HR adjustments always; the full computed figures once processed/paid. */
const payslipSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    month: { type: String, required: true },
    employeeId: { type: String, required: true },
    employee: { type: String, required: true },
    status: { type: String, enum: PAYSLIP_STATUSES, default: 'Draft' },
    bonus: { type: Number, default: 0, min: 0 },
    advance: { type: Number, default: 0, min: 0 },
    remarks: { type: String, default: '' },
    excludedClaims: { type: [String], default: [] },
    figures: { type: mongoose.Schema.Types.Mixed },
    claims: { type: [claimSnapshot], default: [] },
    reimbursement: { type: Number, default: 0 },
    salaryNet: Number,
    net: Number,
    payMode: String,
    paidAt: Date,
    paidBy: String,
    processedAt: Date,
    createdBy: String,
    updatedBy: String,
  },
  { timestamps: true, minimize: false },
);
payslipSchema.index({ month: 1, employeeId: 1 }, { unique: true });
payslipSchema.index({ employeeId: 1, month: -1 });

export const Payslip = mongoose.model('Payslip', payslipSchema, 'payslips');
export const payslipCode = (month: string, employeeId: string) => `PR-${month.replace('-', '').slice(2)}-${employeeId.replace(/^E-/, '')}`;
