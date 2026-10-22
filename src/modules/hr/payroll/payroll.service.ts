import mongoose, { type ClientSession } from 'mongoose';
import { ApiError } from '../../../core/http/ApiError.js';
import { registry, type Ctx } from '../../../core/crud/register.js';
import { decryptField, maskAccount, maskPan } from '../../../core/security/fieldCrypto.js';
import { recordAudit } from '../../audit/audit.service.js';
import { notify } from '../../notifications/notification.service.js';
import { CLAIM_SOURCES } from '../../accounts/claims.js';
import { attendanceRegister } from '../attendance/attendance.register.js';
import { Employee } from '../employees/employee.model.js';
import { daysInMonth, nowIst } from '../time.js';
import { attendanceSummary, monthLabel, payDateOf, processDateOf, structure } from './payroll.engine.js';
import { Payslip, payslipCode } from './payslip.model.js';

type Doc = Record<string, any>;
const AWAITING = ['Pending', 'Submitted', 'Verified'];

const endOf = (month: string) => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

export function monthPhase(month: string, today = nowIst().date) {
  const current = today.slice(0, 7);
  if (month > current) return 'Upcoming';
  if (month === current) return 'Provisional';
  if (today >= payDateOf(month)) return 'Due';
  if (today >= processDateOf(month)) return 'Processing';
  return 'Draft';
}

function assertClosedMonth(month: string) {
  if (month >= nowIst().date.slice(0, 7)) throw ApiError.badRequest(`${monthLabel(month)} is still running; it can be processed after the month ends`);
}

/** Approved salary-reimbursed claims not yet settled, up to the end of `month`. */
export async function claimsFor(employee: string, month: string, excluded: string[] = [], session?: ClientSession) {
  const end = endOf(month);
  const options: Doc[] = [];
  const awaiting: Doc[] = [];
  for (const src of CLAIM_SOURCES) {
    const reg = registry.get(src.module);
    if (!reg) continue;
    const rows = await reg.model
      .find({ [src.claimant]: employee, deletedAt: null, date: { $lte: end }, status: { $in: ['Approved', ...AWAITING] }, settledIn: { $in: [null, ''] } })
      .session(session ?? null)
      .lean<Doc[]>();
    for (const r of rows) {
      if (!src.paidWithSalary(r)) continue;
      const item = { id: r.code, kind: src.kind, module: src.module, date: r.date, title: src.title(r), detail: src.detail(r), amount: Number(r.amount) || 0, claimStatus: r.status };
      (r.status === 'Approved' ? options : awaiting).push(item);
    }
  }
  options.sort((a, b) => a.date.localeCompare(b.date));
  const skip = new Set(excluded);
  return { included: options.filter((c) => !skip.has(c.id)), options, awaiting };
}

function bankInfo(e: Doc, reveal: boolean) {
  const acct = decryptField(e.accountNo);
  const pan = decryptField(e.pan);
  return { payMode: e.payMode || 'Bank Transfer', bankName: e.bankName, accountNo: reveal ? acct : maskAccount(acct), ifsc: e.ifsc, uan: e.uan, pan: reveal ? pan : maskPan(pan) };
}

/** Full payslip row. Paid slips are returned from their stored snapshot and never recomputed. */
export async function computeSlip(e: Doc, month: string, slip: Doc | null, opts: { session?: ClientSession; reveal?: boolean } = {}) {
  const base = {
    id: slip?.code ?? payslipCode(month, e.code), month, employeeId: e.code, employee: e.name, designation: e.designation || e.role, dept: e.dept,
    remarks: slip?.remarks ?? '', bonusInput: slip?.bonus ?? 0, advanceInput: slip?.advance ?? 0, excludedClaims: slip?.excludedClaims ?? [],
    ...bankInfo(e, !!opts.reveal),
  };
  if (slip?.status === 'Paid') {
    return { ...base, ...slip.figures, claims: slip.claims, claimOptions: slip.claims, awaitingClaims: [], reimbursement: slip.reimbursement, salaryNet: slip.salaryNet, net: slip.net, status: 'Paid', paidAt: slip.paidAt, payMode: slip.payMode ?? base.payMode };
  }
  const today = nowIst().date;
  const days = await attendanceRegister.model
    .find({ employee: e.name, deletedAt: null, date: { $gte: `${month}-01`, $lte: endOf(month) } }, { status: 1, ot: 1 })
    .session(opts.session ?? null)
    .lean<Array<{ status: string; ot?: number }>>();
  const att = attendanceSummary(month, e.joining, today, days);
  const s = structure(e, Number(e.ctc) || 0, att.paidDays / att.monthDays, att.otHours, { bonus: slip?.bonus, advance: slip?.advance });
  const claims = await claimsFor(e.name, month, slip?.excludedClaims, opts.session);
  const reimbursement = claims.included.reduce((t, c) => t + c.amount, 0);
  const phase = monthPhase(month, today);
  return {
    ...base, ...att, ...s, salaryNet: s.net, reimbursement, net: s.net + reimbursement,
    claims: claims.included, claimOptions: claims.options, awaitingClaims: claims.awaiting,
    status: slip?.status ?? (phase === 'Upcoming' || phase === 'Provisional' ? phase : 'Draft'),
  };
}

async function eligibleEmployees(month: string, only?: string[]) {
  return Employee.find({
    deletedAt: null, status: { $ne: 'Inactive' }, joining: { $lte: endOf(month) }, ctc: { $gt: 0 },
    ...(only?.length ? { code: { $in: only } } : {}),
  }).sort({ code: 1 }).lean();
}

export async function monthPayroll(month: string, reveal: boolean) {
  const [employees, slips] = await Promise.all([eligibleEmployees(month), Payslip.find({ month }).lean()]);
  const byEmp = new Map(slips.map((s) => [s.employeeId, s]));
  const rows = await Promise.all(employees.map((e) => computeSlip(e, month, byEmp.get(e.code) ?? null, { reveal })));
  const sum = (k: string) => rows.reduce((t, r: Doc) => t + (Number(r[k]) || 0), 0);
  const phase = monthPhase(month);
  const status = !rows.length || phase === 'Upcoming' || phase === 'Provisional' ? phase
    : rows.every((r) => r.status === 'Paid') ? 'Paid' : rows.some((r) => r.status === 'Draft') ? 'Draft' : 'Processed';
  return {
    month, label: monthLabel(month), status, processDate: processDateOf(month), payDate: payDateOf(month), rows,
    totals: { employees: rows.length, gross: sum('totalEarnings'), deductions: sum('deductions'), reimbursement: sum('reimbursement'), net: sum('net'), pf: sum('pf'), esic: sum('esic'), tds: sum('tds') },
  };
}

export async function employeeSlip(month: string, employeeId: string, reveal: boolean) {
  const e = await Employee.findOne({ code: employeeId }).lean();
  if (!e) throw ApiError.notFound('Employee not found');
  return computeSlip(e, month, await Payslip.findOne({ month, employeeId }).lean(), { reveal });
}

export async function adjustSlip(month: string, employeeId: string, patch: { bonus?: number; advance?: number; remarks?: string; excludedClaims?: string[]; status?: 'Draft' | 'Processed' }, ctx: Ctx) {
  const e = await Employee.findOne({ code: employeeId, deletedAt: null }).lean();
  if (!e) throw ApiError.notFound('Employee not found');
  const existing = await Payslip.findOne({ month, employeeId }).lean();
  if (existing?.status === 'Paid') throw ApiError.conflict('This payslip is already paid and cannot be changed');
  if (patch.status === 'Processed') assertClosedMonth(month);
  const slip = await Payslip.findOneAndUpdate(
    { month, employeeId },
    { $set: { ...patch, employee: e.name, updatedBy: ctx.user?.id }, $setOnInsert: { code: payslipCode(month, employeeId), createdBy: ctx.user?.id } },
    { upsert: true, new: true, runValidators: true },
  ).lean();
  await recordAudit({ user: ctx.user, module: 'payroll', action: 'Adjusted payslip', entity: slip!.code, before: existing ?? undefined, after: slip!, ip: ctx.ip, requestId: ctx.requestId });
  return computeSlip(e, month, slip, { reveal: true });
}

export async function processMonth(month: string, ctx: Ctx) {
  assertClosedMonth(month);
  const employees = await eligibleEmployees(month);
  let processed = 0;
  for (const e of employees) {
    const slip = await Payslip.findOne({ month, employeeId: e.code }).lean();
    if (slip?.status === 'Paid') continue;
    const row = await computeSlip(e, month, slip);
    await Payslip.updateOne(
      { month, employeeId: e.code },
      {
        $set: { status: 'Processed', employee: e.name, figures: figuresOf(row), reimbursement: row.reimbursement, salaryNet: row.salaryNet, net: row.net, processedAt: new Date(), updatedBy: ctx.user?.id },
        $setOnInsert: { code: payslipCode(month, e.code), createdBy: ctx.user?.id },
      },
      { upsert: true },
    );
    processed += 1;
  }
  await recordAudit({ user: ctx.user, module: 'payroll', action: 'Processed payroll', entity: month, detail: `${processed} payslip(s)`, ip: ctx.ip, requestId: ctx.requestId });
  return { month, processed };
}

const FIGURE_KEYS = ['monthDays', 'eligibleDays', 'paidDays', 'lop', 'otHours', 'present', 'leave', 'halfDays', 'monthlyGross', 'basic', 'hra', 'special', 'earnedGross', 'otPay', 'bonus', 'totalEarnings', 'pf', 'esic', 'tds', 'advance', 'deductions'];
const figuresOf = (row: Doc) => Object.fromEntries(FIGURE_KEYS.map((k) => [k, row[k]]));

/**
 * Pays salaries for the month. In one transaction per employee: snapshot the payslip as Paid and mark every
 * included "With salary" expense / TA-DA claim Paid with settledIn = payslip code.
 */
export async function payMonth(month: string, input: { employeeIds?: string[]; payMode?: string }, ctx: Ctx) {
  assertClosedMonth(month);
  const employees = await eligibleEmployees(month, input.employeeIds);
  if (!employees.length) throw ApiError.badRequest('No employees to pay for this month');
  const paid: Array<{ employeeId: string; net: number; reimbursement: number; claims: number }> = [];
  const today = nowIst().date;
  for (const e of employees) {
    await mongoose.connection.transaction(async (session) => {
      const slip = await Payslip.findOne({ month, employeeId: e.code }).session(session).lean();
      if (slip?.status === 'Paid') return;
      const row = await computeSlip(e, month, slip, { session });
      const code = slip?.code ?? payslipCode(month, e.code);
      for (const c of row.claims) {
        const reg = registry.get(c.module)!;
        await reg.service.update(c.id, { status: 'Paid', settledIn: code, settledMonth: month, settledOn: today }, { ...ctx, system: true, session, source: 'payroll' });
      }
      await Payslip.updateOne(
        { month, employeeId: e.code },
        {
          $set: {
            status: 'Paid', employee: e.name, figures: figuresOf(row), reimbursement: row.reimbursement, salaryNet: row.salaryNet, net: row.net,
            claims: row.claims.map(({ id, kind, date, title, detail, amount }: Doc) => ({ id, kind, date, title, detail, amount })),
            payMode: input.payMode ?? row.payMode, paidAt: new Date(), paidBy: ctx.user?.id, updatedBy: ctx.user?.id,
          },
          $setOnInsert: { code, createdBy: ctx.user?.id },
        },
        { upsert: true, session },
      );
      paid.push({ employeeId: e.code, net: row.net, reimbursement: row.reimbursement, claims: row.claims.length });
    });
  }
  await recordAudit({ user: ctx.user, module: 'payroll', action: 'Paid salaries', entity: month, detail: `${paid.length} employee(s)`, after: { paid }, ip: ctx.ip, requestId: ctx.requestId });
  const userIds = (await Employee.find({ code: { $in: paid.map((p) => p.employeeId) } }, { userId: 1 }).lean()).map((x) => x.userId).filter(Boolean) as string[];
  if (userIds.length) await notify({ title: `${monthLabel(month)} salary paid`, message: 'Your payslip is available under My Profile.', category: 'Payroll', link: '/me', users: userIds });
  return { month, paid };
}

/** Own payslips for self-service: one row per month since joining (paid snapshots or live drafts). */
export async function myPayslips(employeeId: string, year?: number) {
  const e = await Employee.findOne({ code: employeeId, deletedAt: null }).lean();
  if (!e?.joining) return [];
  const current = nowIst().date.slice(0, 7);
  const months: string[] = [];
  for (let m = e.joining.slice(0, 7); m < current; ) {
    if (!year || Number(m.slice(0, 4)) === year) months.push(m);
    const [y, mm] = m.split('-').map(Number);
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  }
  const slips = new Map((await Payslip.find({ employeeId, month: { $in: months } }).lean()).map((s) => [s.month, s]));
  const rows = await Promise.all(months.slice(-24).map((m) => computeSlip(e, m, slips.get(m) ?? null, { reveal: true })));
  return rows.reverse();
}
