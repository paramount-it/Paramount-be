import { Router } from 'express';
import { invalidateTags } from '../core/cache/cache.js';
import { bus } from '../core/events.js';
import { REGISTERS } from './registers.generated.js';
import { projectsRegister } from './projects/projects/projects.register.js';
import { tasksRegister } from './projects/tasks/tasks.register.js';
import { authorize } from '../core/middleware/auth.js';
import { ok } from '../core/http/respond.js';
import { usersRouter } from './users/users.routes.js';
import { rbacRouter } from './rbac/rbac.routes.js';
import { auditRouter } from './audit/audit.routes.js';
import { notificationRouter } from './notifications/notification.routes.js';
import { approvalRouter } from './approvals/approval.routes.js';
import { registerApprovalListeners } from './approvals/approval.service.js';
import { uploadsRouter } from './uploads/uploads.routes.js';
import { lookupsRouter } from './lookups/lookups.routes.js';
import { employeesRouter } from './hr/employees/employee.routes.js';
import { payrollRouter } from './hr/payroll/payroll.routes.js';
import { mapsRouter } from './hr/location/maps.routes.js';
import { meRouter } from './self/me.routes.js';
import { cmsRouter } from './cms/cms.routes.js';
import { dashboardRouter, reportsRouter } from './dashboard/dashboard.routes.js';
import { exportRouter } from './dashboard/reportExport.js';
import { labourOpsRouter } from './operations/labourOps/labourOps.routes.js';

/** Every register (generated + hand-written dedicated modules). */
export const ALL_REGISTERS = [...REGISTERS, projectsRegister, tasksRegister];

/** Master data that feeds dropdowns; any change drops the lookups cache. */
const LOOKUP_MODULES = new Set(['projects', 'sites', 'contractors', 'vendors', 'materials', 'masters', 'holidays']);

let listening = false;
export function registerListeners() {
  if (listening) return;
  listening = true;
  registerApprovalListeners();
  const onChange = async (e: { module: string }) => {
    const tags = ['dashboard', `report:${e.module}`];
    if (LOOKUP_MODULES.has(e.module)) tags.push('lookups');
    await invalidateTags(...tags);
  };
  bus.on('record.created', onChange);
  bus.on('record.updated', onChange);
  bus.on('record.deleted', onChange);
}

export function buildErpRouter() {
  const r = Router();
  r.use('/me', meRouter);
  r.use('/users', usersRouter);
  r.use('/rbac', rbacRouter);
  r.use('/audit-logs', auditRouter);
  r.use('/notifications', notificationRouter);
  r.use('/approvals', approvalRouter);
  r.use('/uploads', uploadsRouter);
  r.use('/lookups', lookupsRouter);
  r.use('/employees', employeesRouter);
  r.use('/maps', mapsRouter);
  r.use('/payroll', payrollRouter);
  r.use('/cms', cmsRouter);
  r.use('/dashboard', dashboardRouter);
  r.use('/reports/export', exportRouter);
  r.use('/reports', reportsRouter);
  r.use('/labour', labourOpsRouter);

  /** Register catalogue so the ERP can map its config paths to API resources. */
  r.get('/registers', authorize('dashboard', 'view'), (_req, res) => {
    ok(res, ALL_REGISTERS.map((g) => ({ ...g.meta, statuses: g.statusOptions, fields: g.fields })));
  });

  for (const reg of ALL_REGISTERS) r.use(reg.meta.path, reg.router());
  return r;
}
