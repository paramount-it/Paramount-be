import { Router, type Request } from 'express';
import { z } from 'zod';
import { authorize } from '../../../core/middleware/auth.js';
import { validate } from '../../../core/middleware/validate.js';
import { idempotent } from '../../../core/middleware/idempotency.js';
import { ok } from '../../../core/http/respond.js';
import { zCode, zMonth, zText } from '../../../core/http/zod.js';
import { ctxOf } from '../../../core/crud/register.js';
import { can } from '../../rbac/rbac.service.js';
import { salaryBreakup } from './payroll.engine.js';
import { Employee } from '../employees/employee.model.js';
import { ApiError } from '../../../core/http/ApiError.js';
import * as svc from './payroll.service.js';

export const payrollRouter = Router();
const monthParam = z.object({ month: zMonth });

payrollRouter.get('/structure/:employeeId', authorize('payroll', 'view'), validate({ params: z.object({ employeeId: zCode }) }), async (req, res) => {
  if (!(await managesPayroll(req)) && req.valid.params.employeeId !== req.user!.employeeId) throw ApiError.forbidden();
  const e = await Employee.findOne({ code: req.valid.params.employeeId, deletedAt: null }).lean();
  if (!e) throw ApiError.notFound('Employee not found');
  ok(res, salaryBreakup(e));
});

/** View-only payroll access (employees, marketing) is self-service: only the caller's own payslip. */
const managesPayroll = async (req: Request) => (await can(req.user, 'payroll', 'edit')) || (await can(req.user, 'payroll', 'approve'));

payrollRouter.get('/:month', authorize('payroll', 'view'), validate({ params: monthParam }), async (req, res) => {
  if (!(await managesPayroll(req))) throw ApiError.forbidden('Use My Profile to see your own payslips');
  ok(res, await svc.monthPayroll(req.valid.params.month, await can(req.user, 'payroll', 'edit')));
});

payrollRouter.get('/:month/:employeeId', authorize('payroll', 'view'), validate({ params: monthParam.extend({ employeeId: zCode }) }), async (req, res) => {
  const { month, employeeId } = req.valid.params;
  if (!(await managesPayroll(req)) && employeeId !== req.user!.employeeId) throw ApiError.forbidden();
  ok(res, await svc.employeeSlip(month, employeeId, (await can(req.user, 'payroll', 'edit')) || employeeId === req.user!.employeeId));
});

payrollRouter.patch(
  '/:month/:employeeId',
  authorize('payroll', 'edit'),
  validate({
    params: monthParam.extend({ employeeId: zCode }),
    body: z.object({
      bonus: z.coerce.number().min(0).max(1e7).optional(),
      advance: z.coerce.number().min(0).max(1e7).optional(),
      remarks: zText(500).optional(),
      excludedClaims: z.array(zCode).max(200).optional(),
      status: z.enum(['Draft', 'Processed']).optional(),
    }),
  }),
  async (req, res) => {
    ok(res, await svc.adjustSlip(req.valid.params.month, req.valid.params.employeeId, req.body, ctxOf(req)));
  },
);

payrollRouter.post('/:month/process', authorize('payroll', 'edit'), validate({ params: monthParam }), async (req, res) => {
  ok(res, await svc.processMonth(req.valid.params.month, ctxOf(req)));
});

payrollRouter.post(
  '/:month/pay',
  authorize('payroll', 'approve'),
  idempotent(),
  validate({ params: monthParam, body: z.object({ employeeIds: z.array(zCode).max(1000).optional(), payMode: z.enum(['Bank Transfer', 'Cheque', 'Cash']).optional() }) }),
  async (req, res) => {
    ok(res, await svc.payMonth(req.valid.params.month, req.body, ctxOf(req)));
  },
);
