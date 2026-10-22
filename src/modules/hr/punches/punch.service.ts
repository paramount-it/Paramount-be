import { ApiError } from '../../../core/http/ApiError.js';
import { nextCode } from '../../../core/db/counter.js';
import type { Ctx } from '../../../core/crud/register.js';
import { recordAudit } from '../../audit/audit.service.js';
import { SUPER_ADMIN } from '../../rbac/rbac.service.js';
import { attendanceRegister } from '../attendance/attendance.register.js';
import { employeeOfUser } from '../employees/employee.service.js';
import { FULL_DAY_MINS, HALF_DAY_MINS, isLateCheckIn, lateAfterShift, nowIst, timeToMins } from '../time.js';
import { Punch } from './punch.model.js';

type Geo = { lat: number; lng: number; accuracy?: number };

async function me(ctx: Ctx) {
  if (ctx.user?.role === SUPER_ADMIN) throw ApiError.forbidden('Super Admin does not punch in or out');
  const emp = await employeeOfUser(ctx);
  if (!emp) throw ApiError.badRequest('Your login is not linked to an employee record');
  return emp;
}

const minsBetween = (a: string, b: string) => Math.max(0, timeToMins(b)! - timeToMins(a)!);

async function syncAttendance(emp: Record<string, any>, punch: Record<string, any>) {
  const att = attendanceRegister.model;
  const worked = punch.out ? minsBetween(punch.in, punch.out) : undefined;
  const set: Record<string, unknown> = {
    employee: emp.name, employeeId: emp.code, site: punch.site ?? emp.site, in: punch.in, out: punch.out ?? '', late: punch.late, source: 'Punch',
    workedMins: worked, ot: worked !== undefined ? Math.max(0, Math.floor((worked - FULL_DAY_MINS) / 60)) : 0,
    status: worked !== undefined && worked < HALF_DAY_MINS ? 'Half Day' : 'Present',
  };
  const existing = await att.findOne({ employee: emp.name, date: punch.date, deletedAt: null });
  if (existing?.leaveId) return;
  if (existing) await att.updateOne({ _id: existing._id }, { $set: set });
  else await att.create({ ...set, code: await nextCode(attendanceRegister.meta.prefix), date: punch.date });
}

export async function today(ctx: Ctx) {
  const emp = await me(ctx);
  const { date } = nowIst();
  const punch = await Punch.findOne({ employeeId: emp.code, date }).lean();
  return {
    date, punch, shiftIn: emp.shiftIn, shiftOut: emp.shiftOut, lateAfter: lateAfterShift(emp.shiftIn),
    fullDayMins: FULL_DAY_MINS, halfDayBelowMins: HALF_DAY_MINS, defaultMode: emp.site?.startsWith('Head Office') ? 'Office' : 'Site', site: emp.site,
  };
}

export async function punchIn(input: { mode: 'Office' | 'Site' | 'Field Visit'; location?: Geo }, ctx: Ctx) {
  const emp = await me(ctx);
  const now = new Date();
  const { date, time } = nowIst(now);
  if (await Punch.exists({ employeeId: emp.code, date })) throw ApiError.conflict('You have already punched in today');
  const punch = await Punch.create({
    employeeId: emp.code, employee: emp.name, date, mode: input.mode, site: input.mode === 'Site' ? emp.site : undefined,
    in: time, inAt: now, inLoc: input.location, late: isLateCheckIn(time, emp.shiftIn), ip: ctx.ip,
  }).catch((err: { code?: number }) => {
    if (err.code === 11000) throw ApiError.conflict('You have already punched in today');
    throw err;
  });
  await syncAttendance(emp, punch.toObject());
  await recordAudit({ user: ctx.user, module: 'attendance', action: 'Punched in', entity: emp.code, detail: `${date} ${time} · ${input.mode}`, ip: ctx.ip, requestId: ctx.requestId });
  return punch.toJSON();
}

export async function punchOut(input: { location?: Geo }, ctx: Ctx) {
  const emp = await me(ctx);
  const now = new Date();
  const { date, time } = nowIst(now);
  const punch = await Punch.findOneAndUpdate(
    { employeeId: emp.code, date, out: { $in: [null, ''] } },
    { $set: { out: time, outAt: now, outLoc: input.location } },
    { new: true },
  );
  if (!punch) throw ApiError.conflict((await Punch.exists({ employeeId: emp.code, date })) ? 'You have already punched out today' : 'Punch in first');
  await syncAttendance(emp, punch.toObject());
  await recordAudit({ user: ctx.user, module: 'attendance', action: 'Punched out', entity: emp.code, detail: `${date} ${time}`, ip: ctx.ip, requestId: ctx.requestId });
  return punch.toJSON();
}

export async function undoPunchOut(ctx: Ctx) {
  const emp = await me(ctx);
  const { date } = nowIst();
  const punch = await Punch.findOneAndUpdate({ employeeId: emp.code, date, out: { $nin: [null, ''] } }, { $unset: { out: 1, outAt: 1, outLoc: 1 } }, { new: true });
  if (!punch) throw ApiError.conflict('Nothing to undo');
  await syncAttendance(emp, punch.toObject());
  await recordAudit({ user: ctx.user, module: 'attendance', action: 'Undid punch out', entity: emp.code, detail: date, ip: ctx.ip, requestId: ctx.requestId });
  return punch.toJSON();
}

export async function punchHistory(employeeId: string, from: string, to: string) {
  return Punch.find({ employeeId, date: { $gte: from, $lte: to } }).sort({ date: -1 }).lean();
}
