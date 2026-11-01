import { z } from 'zod';
import { ApiError } from '../../../core/http/ApiError.js';
import { defineRegister } from '../../../core/crud/register.js';
import { Employee } from '../employees/employee.model.js';
import { geo, geoCheck, LOCATION_ERRORS, WORK_MODES } from '../punches/punch.model.js';
import { REVIEW_STATUSES } from '../punches/geofence.js';
import { FULL_DAY_MINS, isLateCheckIn, timeToMins } from '../time.js';
import { attendanceFields, attendanceMeta } from './attendance.fields.generated.js';

type Doc = Record<string, any>;

/** Worked minutes, late flag and OT (beyond 9h) derived from check-in/out and the employee's shift. */
export async function deriveTimes(d: Doc) {
  const inM = timeToMins(d.in);
  const outM = timeToMins(d.out);
  const emp = d.employee ? await Employee.findOne({ name: d.employee, deletedAt: null }, { code: 1, shiftIn: 1 }).lean() : null;
  if (emp) d.employeeId = emp.code;
  if (d.in) d.late = isLateCheckIn(d.in, emp?.shiftIn);
  if (inM !== null && outM !== null) {
    if (outM <= inM) throw ApiError.validation([{ path: 'out', message: 'Check-out must be after check-in' }]);
    d.workedMins = outM - inM;
    if (d.ot === undefined || d.ot === null) d.ot = Math.max(0, Math.floor((d.workedMins - FULL_DAY_MINS) / 60));
  }
  return d;
}

export const attendanceRegister = defineRegister({
  ...attendanceMeta,
  fields: attendanceFields,
  ownerField: 'employee',
  extraFields: {
    zod: { source: z.enum(['Manual', 'Punch', 'Leave']).optional(), employeeId: z.string().optional(), late: z.boolean().optional(), workedMins: z.number().optional(), leaveId: z.string().optional() },
    mongoose: {
      source: { type: String, default: 'Manual' }, employeeId: { type: String, index: true }, late: Boolean, workedMins: Number, leaveId: { type: String, index: true }, prevStatus: String,
      // Copied from the day's punch: where the employee was when punching in and out.
      mode: { type: String, enum: WORK_MODES }, inLoc: geo, outLoc: geo,
      inLocError: { type: String, enum: LOCATION_ERRORS }, outLocError: { type: String, enum: LOCATION_ERRORS },
      inAddress: String, outAddress: String,
      inCheck: geoCheck, outCheck: geoCheck, geoReview: { type: String, enum: REVIEW_STATUSES }, geoReviewNote: String,
    },
    readOnly: [
      'source', 'employeeId', 'late', 'workedMins', 'leaveId', 'mode', 'inLoc', 'outLoc', 'inLocError', 'outLocError', 'inAddress', 'outAddress',
      'inCheck', 'outCheck', 'geoReview', 'geoReviewNote',
    ],
  },
  indexes: [{ employee: 1, date: 1 }],
  hooks: {
    async beforeCreate(data, ctx) {
      const dup = await attendanceRegister.model.exists({ employee: data.employee, date: data.date, deletedAt: null }).session(ctx.session ?? null);
      if (dup) throw ApiError.conflict(`Attendance for ${data.employee} on ${data.date} already exists`);
      return deriveTimes(data);
    },
    async beforeUpdate(existing, patch, ctx) {
      if (existing.source === 'Leave' && !ctx.system && patch.status && patch.status !== existing.status) {
        throw ApiError.conflict('This day comes from an approved leave; change the leave request instead');
      }
      const next = { ...existing, ...patch };
      if ((patch.employee || patch.date) && (next.employee !== existing.employee || next.date !== existing.date)) {
        const dup = await attendanceRegister.model.exists({ employee: next.employee, date: next.date, deletedAt: null, _id: { $ne: existing._id } });
        if (dup) throw ApiError.conflict(`Attendance for ${next.employee} on ${next.date} already exists`);
      }
      if ('in' in patch || 'out' in patch || 'employee' in patch) {
        const d = await deriveTimes({ ...next, ot: 'ot' in patch ? patch.ot : undefined });
        return { ...patch, employeeId: d.employeeId, late: d.late, workedMins: d.workedMins, ot: d.ot };
      }
    },
  },
});
