import type { ClientSession } from 'mongoose';
import { ApiError } from '../../../core/http/ApiError.js';
import { nextCode } from '../../../core/db/counter.js';
import { defineRegister } from '../../../core/crud/register.js';
import { attendanceRegister } from '../attendance/attendance.register.js';
import { eachDate, isSunday } from '../time.js';
import { LEAVE_ENTITLEMENT, LEAVE_TYPES, LeaveBalance, type LeaveType } from './leaveBalance.model.js';
import { leaveFields, leaveMeta } from './leave.fields.generated.js';

type Doc = Record<string, any>;
const BLOCKING = ['Pending', 'Approved'];

export const leaveDays = (from: string, to: string) => eachDate(from, to).filter((d) => !isSunday(d));

type Bucket = { entitled: number; used: number };

export async function balanceFor(employee: string, year: number, session?: ClientSession) {
  const b = await LeaveBalance.findOneAndUpdate(
    { employee, year },
    { $setOnInsert: { CL: { entitled: LEAVE_ENTITLEMENT.CL, used: 0 }, SL: { entitled: LEAVE_ENTITLEMENT.SL, used: 0 } } },
    { upsert: true, new: true, session },
  ).lean();
  return b as unknown as Record<LeaveType, Bucket>;
}

export async function balanceSummary(employee: string, year = new Date().getFullYear()) {
  const b = await balanceFor(employee, year);
  return Object.fromEntries(LEAVE_TYPES.map((t) => [t, { entitled: b[t].entitled, used: b[t].used, available: b[t].entitled - b[t].used }]));
}

async function validateRequest(d: Doc, exceptId?: unknown) {
  if (d.to < d.from) throw ApiError.validation([{ path: 'to', message: 'To date cannot be before From date' }]);
  if (d.from.slice(0, 4) !== d.to.slice(0, 4)) throw ApiError.validation([{ path: 'to', message: 'Split leave that crosses a calendar year into two requests' }]);
  const days = leaveDays(d.from, d.to).length;
  if (!days) throw ApiError.validation([{ path: 'to', message: 'The selected range has no working days' }]);
  const overlap = await leaveRegister.model.exists({
    employee: d.employee, status: { $in: BLOCKING }, deletedAt: null, from: { $lte: d.to }, to: { $gte: d.from }, ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  });
  if (overlap) throw ApiError.conflict('This overlaps another pending or approved leave request');
  const bal = await balanceFor(d.employee, Number(d.from.slice(0, 4)));
  const available = bal[d.type as LeaveType].entitled - bal[d.type as LeaveType].used;
  if (days > available) throw ApiError.validation([{ path: 'days', message: `Only ${available} ${d.type} day(s) left this year` }]);
  return { days, balance: `${available - days} ${d.type} left` };
}

async function applyLeave(l: Doc, sign: 1 | -1, session?: ClientSession) {
  const dates = leaveDays(l.from, l.to);
  const year = Number(l.from.slice(0, 4));
  await balanceFor(l.employee, year, session);
  await LeaveBalance.updateOne({ employee: l.employee, year }, { $inc: { [`${l.type}.used`]: sign * dates.length } }, { session });
  const att = attendanceRegister.model;
  if (sign === 1) {
    for (const date of dates) {
      const existing = await att.findOne({ employee: l.employee, date, deletedAt: null }).session(session ?? null);
      if (existing) {
        await att.updateOne({ _id: existing._id }, { $set: { status: l.type, leaveId: l.code, prevStatus: existing.status } }, { session });
      } else {
        await att.create([{ code: await nextCode(attendanceRegister.meta.prefix, session), employee: l.employee, date, status: l.type, ot: 0, source: 'Leave', leaveId: l.code }], { session });
      }
    }
  } else {
    await att.updateMany({ leaveId: l.code, source: 'Leave', deletedAt: null }, { $set: { deletedAt: new Date() } }, { session });
    const kept = await att.find({ leaveId: l.code, deletedAt: null }).session(session ?? null).lean<Doc[]>();
    for (const r of kept) await att.updateOne({ _id: r._id }, { $set: { status: r.prevStatus ?? 'Present' }, $unset: { leaveId: 1, prevStatus: 1 } }, { session });
  }
}

export const leaveRegister = defineRegister({
  ...leaveMeta,
  fields: leaveFields,
  ownerField: 'employee',
  indexes: [{ employee: 1, from: 1 }],
  hooks: {
    async beforeCreate(data) {
      return { ...data, ...(await validateRequest(data)) };
    },
    async beforeUpdate(existing, patch) {
      const changesRequest = ['employee', 'type', 'from', 'to'].some((k) => k in patch && patch[k] !== existing[k]);
      if (!changesRequest) return;
      if (existing.status !== 'Pending') throw ApiError.conflict('Only pending leave requests can be changed');
      return { ...patch, ...(await validateRequest({ ...existing, ...patch }, existing._id)) };
    },
    async afterWrite(after, before, ctx) {
      const was = before?.status === 'Approved';
      const is = after.status === 'Approved';
      if (!was && is) await applyLeave(after, 1, ctx.session);
      if (was && !is) await applyLeave(before!, -1, ctx.session);
    },
    async beforeDelete(existing, ctx) {
      if (existing.status === 'Approved') await applyLeave(existing, -1, ctx.session);
    },
  },
});
