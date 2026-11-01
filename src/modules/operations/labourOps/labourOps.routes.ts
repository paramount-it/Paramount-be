import mongoose from 'mongoose';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ApiError } from '../../../core/http/ApiError.js';
import { ok } from '../../../core/http/respond.js';
import { zCode, zDate, zMonth } from '../../../core/http/zod.js';
import { validate } from '../../../core/middleware/validate.js';
import { authorize } from '../../../core/middleware/auth.js';
import { ctxOf, registry } from '../../../core/crud/register.js';
import { can, SITE_SCOPED_ROLES, SUPER_ADMIN } from '../../rbac/rbac.service.js';
import { recordAudit } from '../../audit/audit.service.js';

type Doc = Record<string, any>;

export const LABOUR_STATUSES = ['Present', 'Half Day', 'Absent', 'Leave', 'Weekly Off', 'Holiday'] as const;
export const LABOUR_PAY_MODES = ['Bank Transfer', 'UPI', 'Cash', 'Cheque', 'Via contractor'] as const;

/** Keyed by (worker, date|month) rather than a document code, so no basePlugin. */
const TRAIL = { createdBy: String, updatedBy: String, deletedAt: { type: Date, default: null } };

/** One direct (Paramount) worker's attendance mark for one day. */
const markSchema = new mongoose.Schema({
  date: { type: String, required: true },
  workerId: { type: String, required: true },
  status: { type: String, enum: LABOUR_STATUSES, required: true },
  ...TRAIL,
}, { timestamps: true });
markSchema.index({ workerId: 1, date: 1 }, { unique: true });
markSchema.index({ date: 1 });
export const LabourMark = mongoose.model('LabourMark', markSchema, 'labour_attendance');

/** Wage payment status of one worker for one month. */
const paySchema = new mongoose.Schema({
  workerId: { type: String, required: true },
  month: { type: String, required: true },
  status: { type: String, enum: ['Paid', 'Pending'], required: true },
  paidOn: String,
  mode: { type: String, enum: LABOUR_PAY_MODES },
  ref: String,
  amount: Number,
  ...TRAIL,
}, { timestamps: true });
paySchema.index({ workerId: 1, month: 1 }, { unique: true });
export const LabourPayment = mongoose.model('LabourPayment', paySchema, 'labour_payments');

/** Worker ids the caller may see (site-scoped roles only see their sites' labour). */
async function visibleWorkers(req: Request, ids?: string[]) {
  const reg = registry.get('labour_register');
  if (!reg) throw ApiError.notFound('Labour register unavailable');
  const u = req.user!;
  const filter: Doc = { deletedAt: null, ...(ids ? { code: { $in: ids } } : {}) };
  if (u.role !== SUPER_ADMIN && SITE_SCOPED_ROLES.has(u.role) && u.sites.length) filter.site = { $in: u.sites };
  const rows = await reg.model.find(filter, { code: 1 }).lean<Doc[]>();
  return new Set(rows.map((r) => r.code as string));
}

async function canAny(req: Request, module: string, actions: Array<'create' | 'edit'>) {
  for (const a of actions) if (await can(req.user, module, a)) return true;
  return false;
}

export const labourOpsRouter = Router();

labourOpsRouter.get(
  '/attendance',
  authorize('manpower', 'view'),
  validate({ query: z.object({ from: zDate, to: zDate, workerId: zCode.optional() }) }),
  async (req, res) => {
    const { from, to, workerId } = req.valid.query;
    if (from > to) throw ApiError.badRequest('from must be on or before to');
    const allowed = await visibleWorkers(req, workerId ? [workerId] : undefined);
    const rows = await LabourMark.find({ deletedAt: null, date: { $gte: from, $lte: to }, workerId: { $in: [...allowed] } }, { _id: 0, date: 1, workerId: 1, status: 1 })
      .limit(20000).lean();
    ok(res, rows);
  },
);

const zDay = z.object({
  paramount: z.record(zCode, z.enum(LABOUR_STATUSES)).default({}),
  gangs: z.record(zCode, z.number().int().min(0).max(5000)).default({}),
});

/** Saves one day's marks: direct workers' statuses and contractor gangs' present counts (manpower rows). */
labourOpsRouter.put(
  '/attendance/:date',
  validate({ params: z.object({ date: zDate }), body: zDay }),
  async (req, res) => {
    const workerOnly = Object.keys((req.body as z.infer<typeof zDay>).gangs).length === 0;
    const allowed = (await canAny(req, 'manpower', ['create', 'edit'])) || (workerOnly && (await can(req.user, 'labour_register', 'edit')));
    if (!allowed) throw ApiError.forbidden();
    const { date } = req.valid.params;
    const { paramount, gangs } = req.body as z.infer<typeof zDay>;
    const ids = Object.keys(paramount);
    if (ids.length > 2000 || Object.keys(gangs).length > 500) throw ApiError.badRequest('Too many entries');
    const visible = await visibleWorkers(req, ids);
    const unknown = ids.filter((id) => !visible.has(id));
    if (unknown.length) throw ApiError.badRequest(`Unknown workers: ${unknown.slice(0, 5).join(', ')}`);

    if (ids.length) {
      await LabourMark.bulkWrite(ids.map((workerId) => ({
        updateOne: {
          filter: { workerId, date },
          update: { $set: { status: paramount[workerId], deletedAt: null, updatedBy: req.user!.id }, $setOnInsert: { createdBy: req.user!.id } },
          upsert: true,
        },
      })));
    }
    const manpower = registry.get('manpower')!;
    for (const [id, present] of Object.entries(gangs)) {
      const row = await manpower.service.get(id, ctxOf(req));
      if (row?.date !== date) throw ApiError.badRequest(`Gang ${id} is not recorded on ${date}`);
      if (row?.countedFrom === 'Named workers') throw ApiError.badRequest(`Gang ${id} is counted from its workers' marks`);
      await manpower.service.update(id, { present }, ctxOf(req));
    }
    await recordAudit({ user: req.user, module: 'manpower', action: 'Marked labour attendance', entity: date, detail: `${ids.length} workers, ${Object.keys(gangs).length} gangs`, ip: req.ip, requestId: String(req.id) });
    ok(res, { date, workers: ids.length, gangs: Object.keys(gangs).length });
  },
);

labourOpsRouter.get(
  '/payments',
  authorize('labour_register', 'view'),
  validate({ query: z.object({ workerId: zCode }) }),
  async (req, res) => {
    const { workerId } = req.valid.query;
    if (!(await visibleWorkers(req, [workerId])).has(workerId)) throw ApiError.notFound('Worker not found');
    ok(res, await LabourPayment.find({ workerId, deletedAt: null }, { _id: 0, workerId: 1, month: 1, status: 1, paidOn: 1, mode: 1, ref: 1, amount: 1 }).sort({ month: -1 }).limit(240).lean());
  },
);

const zPayment = z.discriminatedUnion('status', [
  z.object({ status: z.literal('Paid'), paidOn: zDate, mode: z.enum(LABOUR_PAY_MODES), ref: z.string().trim().max(60).optional(), amount: z.number().min(0).max(10_000_000).optional() }),
  z.object({ status: z.literal('Pending') }),
]);

labourOpsRouter.put(
  '/payments/:workerId/:month',
  validate({ params: z.object({ workerId: zCode, month: zMonth }), body: zPayment }),
  async (req, res) => {
    if (!(await can(req.user, 'labour_register', 'approve'))) throw ApiError.forbidden('Only approvers can record wage payments');
    const { workerId, month } = req.valid.params;
    if (!(await visibleWorkers(req, [workerId])).has(workerId)) throw ApiError.notFound('Worker not found');
    const body = req.body as z.infer<typeof zPayment>;
    const before = await LabourPayment.findOne({ workerId, month }).lean<Doc>();
    const set = body.status === 'Paid'
      ? { status: 'Paid', paidOn: body.paidOn, mode: body.mode, ref: body.ref ?? '', amount: body.amount, deletedAt: null, updatedBy: req.user!.id }
      : { status: 'Pending', paidOn: null, mode: null, ref: null, amount: null, deletedAt: null, updatedBy: req.user!.id };
    const after = await LabourPayment.findOneAndUpdate({ workerId, month }, { $set: set, $setOnInsert: { createdBy: req.user!.id } }, { upsert: true, new: true }).lean<Doc>();
    await recordAudit({
      user: req.user, module: 'labour_register', action: body.status === 'Paid' ? 'Marked wages paid' : 'Reverted wage payment',
      entity: workerId, detail: month, before: before ? { status: before.status, paidOn: before.paidOn } : null, after: { status: after?.status, paidOn: after?.paidOn },
      ip: req.ip, requestId: String(req.id),
    });
    ok(res, { workerId, month, status: after?.status, paidOn: after?.paidOn, mode: after?.mode, ref: after?.ref, amount: after?.amount });
  },
);
