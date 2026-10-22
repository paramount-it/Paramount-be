import { bus, type RecordEvent } from '../../core/events.js';
import { registry, type Ctx } from '../../core/crud/register.js';
import { nextCode } from '../../core/db/counter.js';
import { ApiError } from '../../core/http/ApiError.js';
import { toApi } from '../../core/db/basePlugin.js';
import { can, rolesWith } from '../rbac/rbac.service.js';
import { MODULES } from '../rbac/rbac.generated.js';
import { notify } from '../notifications/notification.service.js';
import { User } from '../users/user.model.js';
import { Approval } from './approval.model.js';

/** Modules whose new records go to an approver queue. */
export const APPROVAL_MODULES = [
  'leave', 'accounts_expenses', 'accounts_tada', 'purchase', 'material_requests', 'contractor_billing',
  'safety_permits', 'receiving', 'wastage', 'site_operations', 'budget_cost',
];
const PENDING = ['Pending', 'Submitted', 'Requested', 'Raised', 'Pending Approval', 'Under Review', 'Verified'];
const TITLE_KEYS = ['title', 'description', 'purpose', 'item', 'material', 'subject', 'name', 'workType', 'type'];
const REQUESTER_KEYS = ['employee', 'raisedBy', 'requestedBy', 'preparedBy', 'submittedBy', 'supervisor', 'contractor'];
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

function describe(module: string, r: Record<string, any>) {
  const title = module === 'leave' ? `${r.type} leave — ${r.employee}` : TITLE_KEYS.map((k) => r[k]).find((v) => typeof v === 'string' && v) ?? r.id;
  const amount = module === 'leave' ? `${r.days ?? '?'} day${r.days === 1 ? '' : 's'}` : typeof r.amount === 'number' ? inr(r.amount) : typeof r.value === 'number' ? inr(r.value) : undefined;
  return { title: String(title).slice(0, 200), amount, requestedBy: REQUESTER_KEYS.map((k) => r[k]).find((v) => typeof v === 'string' && v), date: r.date ?? r.from };
}

async function openApproval(e: RecordEvent) {
  if (!APPROVAL_MODULES.includes(e.module) || !PENDING.includes(e.record.status)) return;
  const reg = registry.get(e.module);
  if (!reg || !reg.statusOptions.includes('Approved')) return;
  const exists = await Approval.findOne({ module: e.module, entity: e.record.id });
  if (exists) {
    if (exists.status !== 'Pending') await Approval.updateOne({ _id: exists._id }, { status: 'Pending', decidedBy: null, decidedAt: null });
    return;
  }
  const d = describe(e.module, e.record);
  await Approval.create({ code: await nextCode('AP'), module: e.module, moduleLabel: MODULES[e.module] ?? e.title, entity: e.record.id, ...d });
  await notify({
    title: `Approval needed — ${d.title}`, message: `${MODULES[e.module] ?? e.title}${d.amount ? ` · ${d.amount}` : ''}${d.requestedBy ? ` · by ${d.requestedBy}` : ''}`,
    link: '/approvals', category: 'Approval', actor: e.user?.name, roles: await rolesWith(e.module, 'approve'),
  });
}

async function notifyRequester(a: { title: string; moduleLabel?: string | null; entity: string; requestedBy?: string | null }, status: string, actor?: string) {
  if (!a.requestedBy) return;
  const requester = await User.findOne({ employeeName: a.requestedBy, deletedAt: null }, { code: 1 }).lean();
  if (requester) {
    await notify({ title: `${a.title} — ${status}`, message: `${a.moduleLabel} ${a.entity} was ${status.toLowerCase()} by ${actor ?? 'the system'}.`, category: 'Approval', users: [requester.code], link: '/approvals' });
  }
}

/** Keeps the inbox in sync when a record is approved/rejected directly from its module screen. */
async function syncDecision(e: RecordEvent) {
  if (e.source === 'approvals' || !APPROVAL_MODULES.includes(e.module) || e.before?.status === e.record.status) return;
  const s = e.record.status;
  if (PENDING.includes(s)) return openApproval(e);
  const status = s === 'Rejected' ? 'Rejected' : ['Approved', 'Paid', 'Closed', 'Certified'].includes(s) ? 'Approved' : null;
  if (!status) return;
  const a = await Approval.findOneAndUpdate({ module: e.module, entity: e.record.id, status: 'Pending' }, { status, decidedBy: e.user?.name, decidedAt: new Date() }, { new: true });
  if (a) await notifyRequester(a, status, e.user?.name);
}

export function registerApprovalListeners() {
  bus.on('record.created', openApproval);
  bus.on('record.updated', syncDecision);
  bus.on('record.deleted', async (e) => {
    await Approval.updateMany({ module: e.module, entity: e.record.id, status: 'Pending' }, { status: 'Rejected', remarks: 'Record deleted', decidedAt: new Date() });
  });
}

export async function listApprovals(ctx: Ctx, q: { page: number; limit: number; status?: string; module?: string }) {
  const visible: string[] = [];
  for (const m of APPROVAL_MODULES) if (await can(ctx.user, m, 'approve')) visible.push(m);
  const filter: Record<string, unknown> = { deletedAt: null, module: { $in: q.module ? visible.filter((m) => m === q.module) : visible } };
  if (q.status) filter.status = q.status;
  const [items, total] = await Promise.all([
    Approval.find(filter).sort({ status: -1, createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    Approval.countDocuments(filter),
  ]);
  return { items: items.map((a) => toApi(a)), total };
}

/** Approve/reject from the Approvals inbox — updates the underlying record through its own service. */
export async function decide(code: string, decision: 'Approved' | 'Rejected', remarks: string | undefined, ctx: Ctx) {
  const a = await Approval.findOne({ code, deletedAt: null });
  if (!a) throw ApiError.notFound('Approval not found');
  if (a.status !== 'Pending') throw ApiError.conflict(`Already ${a.status.toLowerCase()}`);
  if (!(await can(ctx.user, a.module, 'approve'))) throw ApiError.forbidden();
  const reg = registry.get(a.module);
  if (!reg) throw ApiError.badRequest('Module is not approvable');
  const target = decision === 'Approved' ? 'Approved' : 'Rejected';
  if (!reg.statusOptions.includes(target)) throw ApiError.badRequest(`${a.moduleLabel} does not support ${target}`);
  await reg.service.update(a.entity, { status: target }, { ...ctx, source: 'approvals' });
  a.status = decision;
  a.decidedBy = ctx.user?.name;
  a.decidedAt = new Date();
  a.remarks = remarks;
  await a.save();
  await notifyRequester(a, decision, ctx.user?.name);
  return toApi(a.toObject());
}
