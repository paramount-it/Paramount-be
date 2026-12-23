import mongoose, { type InferSchemaType } from 'mongoose';
import { basePlugin, type BaseFields } from '../../../core/db/basePlugin.js';

const s = { type: String, trim: true };

const employeeSchema = new mongoose.Schema(
  {
    name: { ...s, required: true },
    designation: s,
    role: s,
    dept: s,
    site: s,
    reportingTo: s,
    employmentType: { ...s, default: 'Probation' },
    joining: s,
    status: { ...s, enum: ['Active', 'On Leave', 'Resigned', 'Terminated', 'Inactive'], default: 'Active' },
    phone: s,
    email: { ...s, lowercase: true },
    shiftIn: { ...s, default: '08:35' },
    shiftOut: { ...s, default: '18:30' },

    ctc: { type: Number, min: 0 },
    basicPct: { type: Number, default: 50 },
    hraPct: { type: Number, default: 20 },
    otApplicable: { ...s, default: 'Yes' },
    otRate: Number,
    payMode: { ...s, default: 'Bank Transfer' },
    taxRegime: { ...s, enum: ['New', 'Old'], default: 'New' },
    salaryFrom: s,

    dob: s, gender: s, maritalStatus: s, bloodGroup: s, fatherName: s, personalEmail: s,
    emergencyName: s, emergencyRelation: s, emergencyPhone: s, photo: s,
    curLine: s, curCity: s, curState: s, curPin: s,
    permSame: { type: Boolean, default: false }, permLine: s, permCity: s, permState: s, permPin: s,

    aadhaar: String,
    aadhaarIdx: { type: String, select: false },
    pan: String,
    passport: String,
    drivingLicence: String,
    kyc: { ...s, default: 'Pending' },
    aadhaarFile: s, panFile: s,
    accountHolder: s, bankName: s, accountNo: String, ifsc: s, accountType: s, branchName: s, branchAddress: s, chequeFile: s,
    uan: s, pfApplicable: { ...s, default: 'Yes' }, pfNo: s, esicApplicable: { ...s, default: 'No' }, esic: s, file: s,

    locationTracking: { type: Boolean, default: false },
    /** "Fixed location": punches farther than punchRadius from punchLocation are flagged for HR. */
    punchRule: { ...s, enum: ['Anywhere', 'Fixed location'], default: 'Anywhere' },
    punchLocation: { type: new mongoose.Schema({ lat: Number, lng: Number, label: String }, { _id: false }), default: null },
    punchRadius: { type: Number, default: 150 },
    userId: { type: String, index: true },
    /** Set when the employee's app account was deleted on request; their phone and email were removed then. */
    appAccountDeletedAt: Date,
  },
  { minimize: false },
);
employeeSchema.plugin(basePlugin);
employeeSchema.index({ name: 1 });
employeeSchema.index({ site: 1, status: 1 });
employeeSchema.index({ aadhaarIdx: 1 }, { unique: true, partialFilterExpression: { aadhaarIdx: { $type: 'string' } } });

export type EmployeeDoc = InferSchemaType<typeof employeeSchema> & BaseFields;
export const Employee = mongoose.model<EmployeeDoc>('Employee', employeeSchema, 'employees');
export const EMPLOYEE_SENSITIVE = ['aadhaar', 'pan', 'passport', 'drivingLicence', 'accountNo'] as const;
