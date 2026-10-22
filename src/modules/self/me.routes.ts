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
import { datesWithPings, pingsOn, recordPings } from '../hr/location/location.service.js';
import { WORK_MODES } from '../hr/punches/punch.model.js';
import * as punches from '../hr/punches/punch.service.js';
import { myPayslips } from '../hr/payroll/payroll.service.js';

/** Self-service endpoints for the signed-in employee. No module permission needed — always scoped to "me". */
export const meRouter = Router();

const geo = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000).optional() });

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

meRouter.post('/punch/in', rateLimit({ name: 'punch', windowSec: 60, max: 10, key: (r) => r.user!.id }), validate({ body: z.object({ mode: z.enum(WORK_MODES), location: geo.optional() }) }), async (req, res) => {
  ok(res, await punches.punchIn(req.body, ctxOf(req)));
});

meRouter.post('/punch/out', rateLimit({ name: 'punch', windowSec: 60, max: 10, key: (r) => r.user!.id }), validate({ body: z.object({ location: geo.optional() }) }), async (req, res) => {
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
  ok(res, await datesWithPings(emp.code, req.valid.query.from, req.valid.query.to));
});

meRouter.post(
  '/location',
  rateLimit({ name: 'loc', windowSec: 60, max: 30, key: (r) => r.user!.id }),
  validate({ body: z.object({ pings: z.array(geo.extend({ at: z.string().datetime().optional() })).min(1).max(50) }) }),
  async (req, res) => {
    ok(res, await recordPings(req.body.pings, ctxOf(req)));
  },
);
