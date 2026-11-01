import { ApiError } from '../../../core/http/ApiError.js';
import { nextCode } from '../../../core/db/counter.js';
import type { Ctx } from '../../../core/crud/register.js';
import { recordAudit } from '../../audit/audit.service.js';
import { SUPER_ADMIN } from '../../rbac/rbac.service.js';
import { attendanceRegister } from '../attendance/attendance.register.js';
import { employeeOfUser } from '../employees/employee.service.js';
import { FULL_DAY_MINS, HALF_DAY_MINS, isLateCheckIn, lateAfterShift, nowIst, timeToMins } from '../time.js';
import { reverseGeocode } from '../location/maps.service.js';
import { logger } from '../../../config/logger.js';
import { Employee } from '../employees/employee.model.js';
import { checkGeofence, isFlagged } from './geofence.js';
import { Punch, type LOCATION_ERRORS } from './punch.model.js';

type Geo = { lat: number; lng: number; accuracy?: number; mocked?: boolean };
type LocationError = (typeof LOCATION_ERRORS)[number];
type PunchLocation = { location?: Geo; locationError?: LocationError };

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
    status: punch.review === 'Rejected' ? 'Absent' : worked !== undefined && worked < HALF_DAY_MINS ? 'Half Day' : 'Present',
    mode: punch.mode,
    inLoc: punch.inLoc ?? null, inLocError: punch.inLocError ?? null, inAddress: punch.inAddress ?? null,
    outLoc: punch.outLoc ?? null, outLocError: punch.outLocError ?? null, outAddress: punch.outAddress ?? null,
    inCheck: punch.inCheck ?? null, outCheck: punch.outCheck ?? null, geoReview: punch.review ?? null, geoReviewNote: punch.reviewNote ?? null,
  };
  const existing = await att.findOne({ employee: emp.name, date: punch.date, deletedAt: null });
  if (existing?.leaveId) return;
  if (existing) await att.updateOne({ _id: existing._id }, { $set: set });
  else await att.create({ ...set, code: await nextCode(attendanceRegister.meta.prefix), date: punch.date });
}

/** Fills in missing street addresses for a punch (and its attendance row). Returns the updated punch. */
export async function resolvePunchAddresses(punch: Record<string, any>) {
  const set: Record<string, string> = {};
  if (punch.inLoc?.lat != null && !punch.inAddress) {
    const a = await reverseGeocode(punch.inLoc);
    if (a) set.inAddress = a;
  }
  if (punch.outLoc?.lat != null && !punch.outAddress) {
    const a = await reverseGeocode(punch.outLoc);
    if (a) set.outAddress = a;
  }
  if (!Object.keys(set).length) return punch;
  await Punch.updateOne({ _id: punch._id }, { $set: set });
  await attendanceRegister.model.updateOne({ employeeId: punch.employeeId, date: punch.date, source: 'Punch', deletedAt: null }, { $set: set });
  return { ...punch, ...set };
}

const addressLater = (punch: Record<string, any>) => {
  resolvePunchAddresses(punch).catch((err) => logger.warn({ err: (err as Error).message }, 'Punch address lookup failed'));
};

export async function today(ctx: Ctx) {
  const emp = await me(ctx);
  const { date } = nowIst();
  const punch = await Punch.findOne({ employeeId: emp.code, date }).lean();
  return {
    date, punch, shiftIn: emp.shiftIn, shiftOut: emp.shiftOut, lateAfter: lateAfterShift(emp.shiftIn),
    fullDayMins: FULL_DAY_MINS, halfDayBelowMins: HALF_DAY_MINS, defaultMode: emp.site?.startsWith('Head Office') ? 'Office' : 'Site', site: emp.site,
  };
}

export async function punchIn(input: { mode: 'Office' | 'Site' | 'Field Visit' } & PunchLocation, ctx: Ctx) {
  const emp = await me(ctx);
  const now = new Date();
  const { date, time } = nowIst(now);
  if (await Punch.exists({ employeeId: emp.code, date })) throw ApiError.conflict('You have already punched in today');
  const inCheck = checkGeofence(emp, input.location);
  const punch = await Punch.create({
    employeeId: emp.code, employee: emp.name, date, mode: input.mode, site: input.mode === 'Site' ? emp.site : undefined,
    in: time, inAt: now, inLoc: input.location, inLocError: input.location ? undefined : input.locationError ?? 'unsupported',
    inCheck: inCheck ?? undefined, review: isFlagged(inCheck) ? 'Pending' : undefined,
    late: isLateCheckIn(time, emp.shiftIn), ip: ctx.ip,
  }).catch((err: { code?: number }) => {
    if (err.code === 11000) throw ApiError.conflict('You have already punched in today');
    throw err;
  });
  await syncAttendance(emp, punch.toObject());
  addressLater(punch.toObject());
  await recordAudit({ user: ctx.user, module: 'attendance', action: 'Punched in', entity: emp.code, detail: `${date} ${time} · ${input.mode}`, ip: ctx.ip, requestId: ctx.requestId });
  return punch.toJSON();
}

export async function punchOut(input: PunchLocation, ctx: Ctx) {
  const emp = await me(ctx);
  const now = new Date();
  const { date, time } = nowIst(now);
  const outCheck = checkGeofence(emp, input.location);
  const set: Record<string, unknown> = { out: time, outAt: now };
  const unset: Record<string, 1> = { outAddress: 1 };
  if (input.location) { set.outLoc = input.location; unset.outLocError = 1; } else { set.outLocError = input.locationError ?? 'unsupported'; unset.outLoc = 1; }
  if (outCheck) set.outCheck = outCheck; else unset.outCheck = 1;
  const open = { employeeId: emp.code, date, out: { $in: [null, ''] } };
  if (isFlagged(outCheck)) await Punch.updateOne({ ...open, review: { $ne: 'Rejected' } }, { $set: { review: 'Pending' } });
  const punch = await Punch.findOneAndUpdate(open, { $set: set, $unset: unset }, { new: true });
  if (!punch) throw ApiError.conflict((await Punch.exists({ employeeId: emp.code, date })) ? 'You have already punched out today' : 'Punch in first');
  await syncAttendance(emp, punch.toObject());
  addressLater(punch.toObject());
  await recordAudit({ user: ctx.user, module: 'attendance', action: 'Punched out', entity: emp.code, detail: `${date} ${time}`, ip: ctx.ip, requestId: ctx.requestId });
  return punch.toJSON();
}

export async function undoPunchOut(ctx: Ctx) {
  const emp = await me(ctx);
  const { date } = nowIst();
  const punch = await Punch.findOneAndUpdate({ employeeId: emp.code, date, out: { $nin: [null, ''] } }, { $unset: { out: 1, outAt: 1, outLoc: 1, outLocError: 1, outAddress: 1, outCheck: 1 } }, { new: true });
  if (!punch) throw ApiError.conflict('Nothing to undo');
  if (punch.review === 'Pending' && !isFlagged(punch.inCheck as any)) {
    punch.review = undefined;
    await Punch.updateOne({ _id: punch._id }, { $unset: { review: 1 } });
  }
  await syncAttendance(emp, punch.toObject());
  await recordAudit({ user: ctx.user, module: 'attendance', action: 'Undid punch out', entity: emp.code, detail: date, ip: ctx.ip, requestId: ctx.requestId });
  return punch.toJSON();
}

/** HR decision on a punch flagged by the location check. Rejecting marks the day Absent. */
export async function reviewPunch(employeeCode: string, date: string, input: { decision: 'Approved' | 'Rejected'; note?: string }, ctx: Ctx) {
  const emp = await Employee.findOne({ code: employeeCode, deletedAt: null }).lean();
  if (!emp) throw ApiError.notFound('Employee not found');
  const punch = await Punch.findOneAndUpdate(
    { employeeId: emp.code, date, review: { $exists: true } },
    { $set: { review: input.decision, reviewNote: input.note ?? '', reviewedBy: ctx.user?.id, reviewedAt: new Date() } },
    { new: true },
  );
  if (!punch) throw ApiError.conflict('This punch has no location check to review');
  await syncAttendance(emp, punch.toObject());
  await recordAudit({
    user: ctx.user, module: 'attendance', action: `Location check ${input.decision.toLowerCase()}`, entity: emp.code,
    detail: `${date}${input.note ? ` · ${input.note}` : ''}`, ip: ctx.ip, requestId: ctx.requestId,
  });
  return punch.toJSON();
}

export async function punchHistory(employeeId: string, from: string, to: string) {
  return Punch.find({ employeeId, date: { $gte: from, $lte: to } }).sort({ date: -1 }).lean();
}
