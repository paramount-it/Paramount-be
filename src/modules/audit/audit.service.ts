import { logger } from '../../config/logger.js';
import { escapeRegex } from '../../core/http/zod.js';
import { ROLE_LABELS } from '../rbac/rbac.generated.js';
import type { AuthUser } from '../auth/auth.types.js';
import { AuditLog } from './audit.model.js';

const SENSITIVE = /password|token|aadhaar|pan$|accountNo|accountNumber|secret/i;
const IGNORED = new Set(['updatedAt', 'createdAt', 'updatedBy', '_id', '__v']);

/** Field-level diff (masked for sensitive keys) stored with each mutation. */
export function diff(before: Record<string, any> | null | undefined, after: Record<string, any> | null | undefined) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const k of keys) {
    if (IGNORED.has(k)) continue;
    const a = before?.[k];
    const b = after?.[k];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    out[k] = SENSITIVE.test(k) ? { from: a ? '[changed]' : null, to: b ? '[changed]' : null } : { from: a ?? null, to: b ?? null };
  }
  return out;
}

export interface AuditInput {
  user?: AuthUser;
  module: string;
  action: string;
  entity?: string;
  detail?: string;
  before?: Record<string, any> | null;
  after?: Record<string, any> | null;
  ip?: string;
  requestId?: string;
}

export async function recordAudit(a: AuditInput): Promise<void> {
  try {
    const changes = a.before !== undefined || a.after !== undefined ? diff(a.before, a.after) : undefined;
    await AuditLog.create({
      userId: a.user?.id, userName: a.user?.name ?? 'System', role: a.user ? ROLE_LABELS[a.user.role] ?? a.user.role : 'System',
      module: a.module, action: a.action, entity: a.entity, detail: a.detail?.slice(0, 500), changes, ip: a.ip, requestId: a.requestId,
    });
  } catch (err) {
    logger.error({ err, action: a.action }, 'Failed to write audit log');
  }
}

export async function listAudit(q: { page: number; limit: number; module?: string; user?: string; q?: string; from?: string; to?: string }) {
  const filter: Record<string, unknown> = {};
  if (q.module) filter.module = q.module;
  if (q.user) filter.userName = q.user;
  if (q.q) filter.$or = ['action', 'entity', 'detail', 'userName'].map((k) => ({ [k]: { $regex: escapeRegex(q.q!), $options: 'i' } }));
  if (q.from || q.to) filter.at = { ...(q.from ? { $gte: new Date(`${q.from}T00:00:00`) } : {}), ...(q.to ? { $lte: new Date(`${q.to}T23:59:59.999`) } : {}) };
  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ at: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  return {
    items: items.map(({ _id, ...r }) => ({ id: String(_id), ...r })),
    total,
  };
}
