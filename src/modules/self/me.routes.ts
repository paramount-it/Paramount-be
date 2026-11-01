import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../core/middleware/validate.js';
import { rateLimit } from '../../core/middleware/rateLimit.js';
import { ok } from '../../core/http/respond.js';
import { ApiError } from '../../core/http/ApiError.js';
import { zDate, zMonth } from '../../core/http/zod.js';
import { ctxOf } from '../../core/crud/register.js';
import { SUPER_ADMIN } from '../rbac/rbac.service.js';
import { attendanceMonth, claimsOf } from '../hr/employees/employee.history.js';
import { employeeOfUser, presentEmployee, salaryPreview } from '../hr/employees/employee.service.js';
import { balanceSummary } from '../hr/leave/leave.register.js';
import { env } from '../../config/env.js';
import { pingsOn, recordPings } from '../hr/location/location.service.js';
import { locationDay, trackedDates } from '../hr/location/location.day.js';
import { LOCATION_ERRORS, Punch, WORK_MODES } from '../hr/punches/punch.model.js';
import { nowIst } from '../hr/time.js';
import * as punches from '../hr/punches/punch.service.js';
import { myPayslips } from '../hr/payroll/payroll.service.js';

/** Self-service endpoints for the signed-in employee. No module permission needed — always scoped to "me". */
export const meRouter = Router();

const geo = z.object({
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000).optional(),
  /** The app reports Android's "mock location" flag; such punches are flagged for HR. */
  mocked: z.boolean().optional(),
});

async function myEmployee(req: Parameters<typeof ctxOf>[0]) {
  const emp = await employeeOfUser(ctxOf(req));
  if (!emp) throw ApiError.notFound('Your login is not linked to an employee record');
  return emp;
}

meRouter.get('/employee', async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, { ...presentEmployee(emp, false), salary: salaryPreview(emp), usesPunch: req.user!.role !== SUPER_ADMIN });
});

meRouter.get('/punch/today', async (req, res) => {
  ok(res, await punches.today(ctxOf(req)));
});

const punchLocation = { location: geo.optional(), locationError: z.enum(LOCATION_ERRORS).optional() };

meRouter.post('/punch/in', rateLimit({ name: 'punch', windowSec: 60, max: 10, key: (r) => r.user!.id }), validate({ body: z.object({ mode: z.enum(WORK_MODES), ...punchLocation }) }), async (req, res) => {
  ok(res, await punches.punchIn(req.body, ctxOf(req)));
});

meRouter.post('/punch/out', rateLimit({ name: 'punch', windowSec: 60, max: 10, key: (r) => r.user!.id }), validate({ body: z.object(punchLocation) }), async (req, res) => {
  ok(res, await punches.punchOut(req.body, ctxOf(req)));
});

meRouter.post('/punch/undo-out', async (req, res) => {
  ok(res, await punches.undoPunchOut(ctxOf(req)));
});

meRouter.get('/attendance', validate({ query: z.object({ month: zMonth }) }), async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, await attendanceMonth(emp.name, req.valid.query.month));
});

meRouter.get('/payslips', validate({ query: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }) }), async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, await myPayslips(emp.code, req.valid.query.year));
});

meRouter.get('/claims', validate({ query: z.object({ from: zDate.optional(), to: zDate.optional() }) }), async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, await claimsOf(emp.name, req.valid.query.from, req.valid.query.to));
});

meRouter.get('/leave-balance', validate({ query: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }) }), async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, await balanceSummary(emp.name, req.valid.query.year));
});

meRouter.get('/location', validate({ query: z.object({ date: zDate }) }), async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, { tracking: !!emp.locationTracking, pings: await pingsOn(emp.code, req.valid.query.date) });
});

meRouter.get('/location/dates', validate({ query: z.object({ from: zDate, to: zDate }) }), async (req, res) => {
  const emp = await myEmployee(req);
  ok(res, await trackedDates(emp.code, req.valid.query.from, req.valid.query.to));
});

meRouter.get('/location/day', validate({ query: z.object({ date: zDate }) }), async (req, res) => {
  ok(res, await locationDay(await myEmployee(req), req.valid.query.date));
});

/** What the app's background tracker should do right now (poll on app start, resume and after punch in/out). */
meRouter.get('/location/config', async (req, res) => {
  const emp = await myEmployee(req);
  const { date } = nowIst();
  const punch = await Punch.findOne({ employeeId: emp.code, date }, { in: 1, out: 1 }).lean();
  const punchedIn = Boolean(punch?.in && !punch.out);
  ok(res, {
    date, tracking: Boolean(emp.locationTracking), punchedIn,
    shouldTrack: Boolean(emp.locationTracking) && punchedIn,
    intervalSec: env.LOCATION_INTERVAL_SEC, maxBatch: 50, maxAgeHours: 24,
  });
});

const pingBody = geo.extend({
  at: z.string().datetime({ offset: true }).optional(),
  speed: z.number().min(0).max(100).optional(),
  battery: z.number().min(0).max(100).optional(),
  source: z.enum(['app', 'web']).optional(),
});

meRouter.post(
  '/location',
  rateLimit({ name: 'loc', windowSec: 60, max: 30, key: (r) => r.user!.id }),
  validate({ body: z.object({ pings: z.array(pingBody).min(1).max(50) }) }),
  async (req, res) => {
    ok(res, await recordPings(req.body.pings, ctxOf(req)));
  },
);
