import { Router, type Request } from 'express';
import { z } from 'zod';
import { authorize } from '../../../core/middleware/auth.js';
import { validate } from '../../../core/middleware/validate.js';
import { created, noContent, ok, pageMeta } from '../../../core/http/respond.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { listQuery, zCode, zDate, zMonth } from '../../../core/http/zod.js';
import { ctxOf } from '../../../core/crud/register.js';
import { can } from '../../rbac/rbac.service.js';
import { myPayslips } from '../payroll/payroll.service.js';
import { attendanceMonth, claimsOf } from './employee.history.js';
import { pingsOn } from '../location/location.service.js';
import { locationDay, trackedDates } from '../location/location.day.js';
import { punchHistory, reviewPunch } from '../punches/punch.service.js';
import { balanceSummary } from '../leave/leave.register.js';
import { cancelEmployeeAccountDeletion, requestEmployeeAccountDeletion } from '../../self/accountDeletion.service.js';
import { employeeCreate, employeeUpdate } from './employee.schema.js';
import * as svc from './employee.service.js';

export const employeesRouter = Router();
const idParam = z.object({ id: zCode });

employeesRouter.get(
  '/',
  authorize('employees', 'view'),
  validate({ query: listQuery.extend({ status: z.string().max(40).optional(), dept: z.string().max(80).optional(), role: z.string().max(80).optional(), site: z.string().max(160).optional() }) }),
  async (req, res) => {
    const q = req.valid.query;
    const { items, total } = await svc.listEmployees(q, ctxOf(req));
    ok(res, items, pageMeta(q.page, q.limit, total));
  },
);

employeesRouter.get('/:id', authorize('employees', 'view'), validate({ params: idParam }), async (req, res) => {
  ok(res, await svc.getEmployee(req.valid.params.id, ctxOf(req)));
});

employeesRouter.post('/', authorize('employees', 'create'), validate({ body: employeeCreate }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  created(res, await svc.createEmployee(req.body, ctxOf(req)));
});

employeesRouter.patch('/:id', authorize('employees', 'edit'), validate({ params: idParam, body: employeeUpdate }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  ok(res, await svc.updateEmployee(req.valid.params.id, req.body, ctxOf(req)));
});

employeesRouter.delete('/:id', authorize('employees', 'delete'), validate({ params: idParam }), async (req, res) => {
  await svc.deleteEmployee(req.valid.params.id, ctxOf(req));
  noContent(res);
});

/** For deletion requests received by email. */
employeesRouter.post('/:id/account-deletion', authorize('employees', 'delete'), validate({ params: idParam }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await requestEmployeeAccountDeletion(emp.code, ctxOf(req)));
});

employeesRouter.delete('/:id/account-deletion', authorize('employees', 'delete'), validate({ params: idParam }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await cancelEmployeeAccountDeletion(emp.code, ctxOf(req)));
});

employeesRouter.put('/:id/tracking', authorize('employees', 'edit'), validate({ params: idParam, body: z.object({ on: z.boolean() }) }), async (req, res) => {
  ok(res, await svc.setTracking(req.valid.params.id, req.body.on, ctxOf(req)));
});

employeesRouter.get('/:id/location', authorize('employees', 'view'), validate({ params: idParam, query: z.object({ date: zDate }) }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, { tracking: emp.locationTracking, pings: await pingsOn(emp.code, req.valid.query.date) });
});

employeesRouter.get('/:id/location/dates', authorize('employees', 'view'), validate({ params: idParam, query: z.object({ from: zDate, to: zDate }) }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await trackedDates(emp.code, req.valid.query.from, req.valid.query.to));
});

employeesRouter.put(
  '/:id/punches/:date/review',
  authorize('attendance', 'edit'),
  validate({ params: idParam.extend({ date: zDate }), body: z.object({ decision: z.enum(['Approved', 'Rejected']), note: z.string().trim().max(300).optional() }) }),
  async (req, res) => {
    const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
    ok(res, await reviewPunch(emp.code, req.valid.params.date, req.body, ctxOf(req)));
  },
);

employeesRouter.get('/:id/location/day', authorize('employees', 'view'), validate({ params: idParam, query: z.object({ date: zDate }) }), async (req, res) => {
  ok(res, await locationDay(await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req)), req.valid.query.date));
});

employeesRouter.get('/:id/punches', authorize('attendance', 'view'), validate({ params: idParam, query: z.object({ from: zDate, to: zDate }) }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await punchHistory(emp.code, req.valid.query.from, req.valid.query.to));
});

employeesRouter.get('/:id/attendance', authorize('attendance', 'view'), validate({ params: idParam, query: z.object({ month: zMonth }) }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await attendanceMonth(emp.name, req.valid.query.month));
});

/** Salary history is for payroll managers (edit / approve); view-only payroll access is self-service. */
async function assertPayrollManager(req: Request) {
  if (!((await can(req.user, 'payroll', 'edit')) || (await can(req.user, 'payroll', 'approve')))) throw ApiError.forbidden('Use My Profile to see your own payslips');
}

employeesRouter.get('/:id/payslips', authorize('payroll', 'view'), validate({ params: idParam, query: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }) }), async (req, res) => {
  await assertPayrollManager(req);
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await myPayslips(emp.code, req.valid.query.year));
});

employeesRouter.get('/:id/claims', authorize('payroll', 'view'), validate({ params: idParam, query: z.object({ from: zDate.optional(), to: zDate.optional() }) }), async (req, res) => {
  await assertPayrollManager(req);
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await claimsOf(emp.name, req.valid.query.from, req.valid.query.to));
});

employeesRouter.get('/:id/leave-balance', authorize('leave', 'view'), validate({ params: idParam, query: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }) }), async (req, res) => {
  const emp = await svc.getEmployeeDoc(req.valid.params.id, ctxOf(req));
  ok(res, await balanceSummary(emp.name, req.valid.query.year));
});
