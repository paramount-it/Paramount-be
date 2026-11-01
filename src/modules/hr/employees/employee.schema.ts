import { z } from 'zod';
import { optionalNumber, zDate, zText, zTime } from '../../../core/http/zod.js';
import { timeToMins } from '../time.js';

const blank = (v: unknown) => (v === '' || v === null ? undefined : v);
const opt = <T extends z.ZodTypeAny>(t: T) => z.preprocess(blank, t.optional());
const text = (max = 200) => opt(zText(max));
const phone = z.string().trim().regex(/^(\+91[\s-]?)?[6-9]\d{4}\s?\d{5}$/, 'Enter a valid 10-digit Indian mobile number');
const pin = z.string().regex(/^\d{6}$/, 'PIN code must be 6 digits');

const fields = {
  name: zText(120).min(1, 'Full name is required'),
  designation: text(120),
  role: zText(80).min(1, 'Role is required'),
  dept: zText(80).min(1, 'Department is required'),
  site: zText(160).min(1, 'Assigned site is required'),
  reportingTo: text(120),
  employmentType: text(40),
  joining: zDate,
  status: opt(z.enum(['Active', 'On Leave', 'Resigned', 'Terminated', 'Inactive'])),
  phone,
  email: z.string().trim().toLowerCase().email().max(200),
  shiftIn: zTime,
  shiftOut: zTime,

  ctc: z.coerce.number().positive('Salary must be more than zero').max(1e8),
  basicPct: optionalNumber({ min: 30, max: 80 }),
  hraPct: optionalNumber({ min: 0, max: 50 }),
  otApplicable: opt(z.enum(['Yes', 'No'])),
  otRate: optionalNumber({ min: 0, max: 1e5 }),
  payMode: text(40),
  taxRegime: opt(z.enum(['New', 'Old'])),
  salaryFrom: opt(zDate),

  dob: opt(zDate), gender: text(20), maritalStatus: text(20), bloodGroup: text(5), fatherName: text(120),
  personalEmail: opt(z.string().trim().toLowerCase().email().max(200)),
  emergencyName: text(120), emergencyRelation: text(40), emergencyPhone: opt(phone), photo: text(60),
  curLine: text(300), curCity: text(80), curState: text(80), curPin: opt(pin),
  permSame: opt(z.boolean()), permLine: text(300), permCity: text(80), permState: text(80), permPin: opt(pin),

  aadhaar: opt(z.string().regex(/^[2-9]\d{11}$/, 'Aadhaar must be 12 digits and cannot start with 0 or 1')),
  pan: opt(z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'PAN format is ABCDE1234F')),
  passport: text(20), drivingLicence: text(30),
  kyc: opt(z.enum(['Pending', 'Verified', 'Rejected'])),
  aadhaarFile: text(60), panFile: text(60),
  accountHolder: text(120), bankName: text(120),
  accountNo: opt(z.string().regex(/^\d{9,18}$/, 'Account number must be 9–18 digits')),
  ifsc: opt(z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC format is ABCD0123456')),
  accountType: text(30), branchName: text(120), branchAddress: text(300), chequeFile: text(60),
  uan: opt(z.string().regex(/^\d{12}$/, 'UAN must be 12 digits')),
  pfApplicable: opt(z.enum(['Yes', 'No'])), pfNo: text(40), esicApplicable: opt(z.enum(['Yes', 'No'])), esic: text(30), file: text(60),
  locationTracking: opt(z.boolean()),
  punchRule: opt(z.enum(['Anywhere', 'Fixed location'])),
  punchLocation: z
    .object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), label: z.string().trim().max(300).optional() })
    .nullable()
    .optional(),
  punchRadius: optionalNumber({ min: 25, max: 5000 }),
};

const login = {
  loginEnabled: opt(z.boolean()),
  loginRole: opt(z.string().regex(/^[a-z_]{2,40}$/)),
  password: opt(z.string().max(200)),
};

function crossChecks(v: Record<string, any>, ctx: z.RefinementCtx) {
  if (v.shiftIn && v.shiftOut && timeToMins(v.shiftOut)! <= timeToMins(v.shiftIn)!) {
    ctx.addIssue({ code: 'custom', path: ['shiftOut'], message: 'Logout time must be after login time' });
  }
  if ((v.basicPct ?? 50) + (v.hraPct ?? 20) > 100) ctx.addIssue({ code: 'custom', path: ['hraPct'], message: 'Basic + HRA cannot exceed 100%' });
  if (v.salaryFrom && v.joining && v.salaryFrom < v.joining) ctx.addIssue({ code: 'custom', path: ['salaryFrom'], message: 'Cannot be before the joining date' });
}

export const employeeCreate = z.object({ ...fields, ...login }).strip().superRefine(crossChecks);
export const employeeUpdate = z
  .object(Object.fromEntries(Object.entries({ ...fields, ...login }).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])))
  .strip()
  .superRefine(crossChecks);

export type EmployeeInput = z.infer<typeof employeeCreate>;
