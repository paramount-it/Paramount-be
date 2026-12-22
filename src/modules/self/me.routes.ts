import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { validate } from '../../core/middleware/validate.js';
import { rateLimit } from '../../core/middleware/rateLimit.js';
import { ok } from '../../core/http/respond.js';
import { ApiError } from '../../core/http/ApiError.js';
import { zCode, zDate, zMonth, zText } from '../../core/http/zod.js';
import { ctxOf } from '../../core/crud/register.js';
import { SUPER_ADMIN } from '../rbac/rbac.service.js';
import { attendanceMonth, claimsOf } from '../hr/employees/employee.history.js';
import { employeeOfUser, presentEmployee, salaryPreview } from '../hr/employees/employee.service.js';
import { balanceSummary, leaveRegister } from '../hr/leave/leave.register.js';
import { LEAVE_TYPES } from '../hr/leave/leaveBalance.model.js';
import { env } from '../../config/env.js';
import { pingsOn, recordPings } from '../hr/location/location.service.js';
import { locationDay, trackedDates } from '../hr/location/location.day.js';
import { LOCATION_ERRORS, Punch, WORK_MODES } from '../hr/punches/punch.model.js';
import { nowIst } from '../hr/time.js';
import * as punches from '../hr/punches/punch.service.js';
import { myPayslips } from '../hr/payroll/payroll.service.js';
import { GRIEVANCE_CATEGORIES, grievancesRegister } from '../hr/grievances/grievances.register.js';
import { notify } from '../notifications/notification.service.js';
import { cancelAccountDeletion, getDeletionStatus, requestAccountDeletion } from './accountDeletion.service.js';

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

const requireMobileApp: RequestHandler = (req, _res, next) => {
  if (req.get('x-client') !== 'mobile') return next(ApiError.forbidden('Account deletion is available in the employee app only'));
  next();
};

meRouter.get('/account/deletion', requireMobileApp, async (req, res) => {
  ok(res, await getDeletionStatus(ctxOf(req)));
});

meRouter.post(
  '/account/deletion',
  requireMobileApp,
  rateLimit({ name: 'account-deletion', windowSec: 900, max: 5, key: (r) => r.user!.id }),
  validate({ body: z.object({ password: z.string().min(1).max(200) }) }),
  async (req, res) => {
    ok(res, await requestAccountDeletion(req.body.password, ctxOf(req)));
  },
);

meRouter.post('/account/deletion/cancel', requireMobileApp, async (req, res) => {
  ok(res, await cancelAccountDeletion(ctxOf(req)));
});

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

const myCtx = (req: Parameters<typeof ctxOf>[0], employeeName: string) => ({ ...ctxOf(req), user: { ...req.user!, employeeName } });

meRouter.get('/leave', async (req, res) => {
  const emp = await myEmployee(req);
  const rows = await leaveRegister.model
    .find({ employee: emp.name, deletedAt: null }, { _id: 0, code: 1, type: 1, from: 1, to: 1, days: 1, reason: 1, status: 1 })
    .sort({ from: -1 }).limit(30).lean();
  ok(res, rows.map(({ code, ...l }) => ({ id: code, ...l })));
});

meRouter.post(
  '/leave',
  rateLimit({ name: 'leave', windowSec: 3600, max: 20, key: (r) => r.user!.id }),
  validate({ body: z.object({ type: z.enum(LEAVE_TYPES), from: zDate, to: zDate, reason: zText(1000).min(3) }) }),
  async (req, res) => {
    const emp = await myEmployee(req);
    const l = await leaveRegister.service.create({ ...req.body, employee: emp.name, status: 'Pending' }, myCtx(req, emp.name));
    ok(res, { id: l.id, type: l.type, from: l.from, to: l.to, days: l.days, reason: l.reason, status: l.status }, undefined, 201);
  },
);

/** Withdraws one of my own requests while it is still pending. */
meRouter.delete('/leave/:id', validate({ params: z.object({ id: zCode }) }), async (req, res) => {
  const emp = await myEmployee(req);
  const l = await leaveRegister.model.findOne({ code: req.valid.params.id, employee: emp.name, deletedAt: null }, { status: 1 }).lean<{ status: string }>();
  if (!l) throw ApiError.notFound('Leave request not found');
  if (l.status !== 'Pending') throw ApiError.conflict('Only pending requests can be withdrawn');
  await leaveRegister.service.remove(req.valid.params.id, { ...myCtx(req, emp.name), system: true });
  res.status(204).end();
});

meRouter.get('/grievances', async (req, res) => {
  const emp = await myEmployee(req);
  const rows = await grievancesRegister.model
    .find({ employee: emp.name, deletedAt: null }, { _id: 0, code: 1, date: 1, category: 1, subject: 1, details: 1, status: 1, resolution: 1 })
    .sort({ createdAt: -1 }).limit(50).lean();
  ok(res, rows.map(({ code, ...g }) => ({ id: code, ...g })));
});

meRouter.post(
  '/grievances',
  rateLimit({ name: 'grievance', windowSec: 3600, max: 10, key: (r) => r.user!.id }),
  validate({ body: z.object({ category: z.enum(GRIEVANCE_CATEGORIES as [string, ...string[]]), subject: zText(150).min(3), details: zText(4000).min(10) }) }),
  async (req, res) => {
    const emp = await myEmployee(req);
    const g = await grievancesRegister.service.create(
      { ...req.body, date: nowIst().date, employee: emp.name, routedTo: 'HR', status: 'Open' },
      myCtx(req, emp.name),
    );
    await notify({
      title: `New grievance from ${emp.name}`, message: `${g.category}: ${g.subject}`,
      category: 'HR', link: '/hr-grievances', roles: ['hr', SUPER_ADMIN], actor: emp.name,
    });
    ok(res, { id: g.id, date: g.date, category: g.category, subject: g.subject, details: g.details, status: g.status }, undefined, 201);
  },
);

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
