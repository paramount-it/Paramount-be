import { Router } from 'express';
import { z } from 'zod';
import { cached } from '../../core/cache/cache.js';
import { registry } from '../../core/crud/register.js';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { ApiError } from '../../core/http/ApiError.js';
import { ok } from '../../core/http/respond.js';
import { zDate } from '../../core/http/zod.js';
import { can, getPermissions } from '../rbac/rbac.service.js';
import { Approval } from '../approvals/approval.model.js';
import { Enquiry } from '../cms/cms.model.js';
import { Employee } from '../hr/employees/employee.model.js';
import { nowIst } from '../hr/time.js';

type Doc = Record<string, any>;

async function byStatus(module: string, filter: Doc = {}) {
  const reg = registry.get(module);
  if (!reg) return {};
  const rows = await reg.model.aggregate<{ _id: string; n: number }>([{ $match: { deletedAt: null, ...filter } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  return Object.fromEntries(rows.map((r) => [r._id ?? 'None', r.n]));
}

async function sumOf(module: string, field: string, filter: Doc = {}) {
  const reg = registry.get(module);
  if (!reg) return 0;
  const [row] = await reg.model.aggregate<{ t: number }>([{ $match: { deletedAt: null, ...filter } }, { $group: { _id: null, t: { $sum: `$${field}` } } }]);
  return row?.t ?? 0;
}

/** Each block is computed only when the role may view that module. */
const BLOCKS: Record<string, (today: string) => Promise<unknown>> = {
  projects: async () => {
    const reg = registry.get('projects')!;
    const [agg] = await reg.model.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: null, total: { $sum: 1 }, value: { $sum: '$value' }, progress: { $avg: '$progress' } } }]);
    return { ...(agg ?? { total: 0, value: 0, progress: 0 }), _id: undefined, byStatus: await byStatus('projects') };
  },
  tasks: async (today) => ({ byStatus: await byStatus('tasks'), overdue: await registry.get('tasks')!.model.countDocuments({ deletedAt: null, status: { $in: ['Pending', 'In Progress'] }, due: { $lt: today } }) }),
  attendance: async (today) => {
    const [bySite, staff] = await Promise.all([
      registry.get('attendance')!.model.aggregate<{ _id: { site?: string; status?: string }; n: number }>([
        { $match: { deletedAt: null, date: today } },
        { $group: { _id: { site: '$site', status: '$status' }, n: { $sum: 1 } } },
      ]),
      Employee.aggregate<{ _id?: string; n: number }>([{ $match: { deletedAt: null, status: 'Active' } }, { $group: { _id: '$site', n: { $sum: 1 } } }]),
    ]);
    const statusTotals: Doc = {};
    const sites: Doc = {};
    for (const { _id, n } of bySite) {
      const status = _id.status ?? 'None';
      statusTotals[status] = (statusTotals[status] ?? 0) + n;
      ((sites[_id.site ?? ''] ??= {})[status] = n);
    }
    return {
      date: today,
      byStatus: statusTotals,
      bySite: sites,
      employees: staff.reduce((t, s) => t + s.n, 0),
      employeesBySite: Object.fromEntries(staff.map((s) => [s._id ?? '', s.n])),
    };
  },
  leave: async () => ({ byStatus: await byStatus('leave') }),
  accounts_expenses: async (today) => ({ byStatus: await byStatus('accounts_expenses'), monthTotal: await sumOf('accounts_expenses', 'amount', { date: { $gte: `${today.slice(0, 7)}-01` } }) }),
  accounts_tada: async () => ({ byStatus: await byStatus('accounts_tada') }),
  safety_incidents: async () => ({ byStatus: await byStatus('safety_incidents') }),
  safety_corrective: async () => ({ byStatus: await byStatus('safety_corrective') }),
  site_issues: async () => ({ byStatus: await byStatus('site_issues') }),
  material_requests: async () => ({ byStatus: await byStatus('material_requests') }),
  purchase: async () => ({ byStatus: await byStatus('purchase') }),
  client_billing: async () => ({ byStatus: await byStatus('client_billing') }),
  website: async () => ({ newEnquiries: await Enquiry.countDocuments({ deletedAt: null, status: 'New' }) }),
  approvals: async () => ({ pending: await Approval.countDocuments({ status: 'Pending' }) }),
};

export const dashboardRouter = Router();

dashboardRouter.get('/', authorize('dashboard', 'view'), async (req, res) => {
  const perms = await getPermissions(req.user!.role);
  const visible = Object.keys(BLOCKS).filter((m) => perms[m]?.view).sort();
  const today = nowIst().date;
  const data = await cached(`dash:${today}:${visible.join(',')}`, 60, async () => {
    const out: Doc = {};
    await Promise.all(visible.map(async (m) => (out[m] = await BLOCKS[m](today))));
    return out;
  }, ['dashboard']);
  ok(res, data);
});

export const reportsRouter = Router();

/** Generic MIS: status counts and monthly totals for any register the user can see. */
reportsRouter.get(
  '/:module',
  authorize('reports', 'view'),
  validate({ params: z.object({ module: z.string().regex(/^[a-z_]{2,40}$/) }), query: z.object({ from: zDate.optional(), to: zDate.optional() }) }),
  async (req, res) => {
    const { module } = req.valid.params;
    const reg = registry.get(module);
    if (!reg) throw ApiError.notFound('Unknown report');
    if (!(await can(req.user, module, 'view'))) throw ApiError.forbidden();
    const { from, to } = req.valid.query;
    const dateKey = reg.meta.dateKey;
    const match: Doc = { deletedAt: null, ...(dateKey && (from || to) ? { [dateKey]: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {}) };
    const amountKey = reg.fields.find((f) => f.type === 'number' && /amount|value|total|cost/i.test(f.key))?.key;
    const data = await cached(`report:${module}:${from ?? ''}:${to ?? ''}`, 60, async () => {
      const [statusRows, monthRows, total] = await Promise.all([
        reg.statusOptions.length ? reg.model.aggregate([{ $match: match }, { $group: { _id: '$status', count: { $sum: 1 }, ...(amountKey ? { amount: { $sum: `$${amountKey}` } } : {}) } }]) : [],
        dateKey ? reg.model.aggregate([{ $match: match }, { $group: { _id: { $substrBytes: [`$${dateKey}`, 0, 7] }, count: { $sum: 1 }, ...(amountKey ? { amount: { $sum: `$${amountKey}` } } : {}) } }, { $sort: { _id: 1 } }]) : [],
        reg.model.countDocuments(match),
      ]);
      return {
        module, title: reg.meta.title, total, amountKey,
        byStatus: statusRows.map((r: Doc) => ({ status: r._id, count: r.count, amount: r.amount })),
        byMonth: monthRows.map((r: Doc) => ({ month: r._id, count: r.count, amount: r.amount })),
      };
    }, ['dashboard', `report:${module}`]);
    ok(res, data);
  },
);
