import type { Model } from 'mongoose';
import { registry, type RegisterHooks } from '../../core/crud/register.js';
import { ApiError } from '../../core/http/ApiError.js';
import { escapeRegex } from '../../core/http/zod.js';

type Doc = Record<string, any>;

/** "MB-07, MB-08" → ['MB-07', 'MB-08']; the field stays free text so older typed references remain valid. */
export const parseMbRefs = (value: unknown) =>
  String(value ?? '').split(/[,;]+/).map((s) => s.trim()).filter(Boolean);

/**
 * Checks the MB sheets quoted on a bill: every sheet that exists in the Measurement Book must be fully approved and
 * not already billed on another (non-rejected) bill of the same register. Unknown references are left alone.
 */
async function checkSheets(bills: Model<any>, billLabel: (d: Doc) => string, bill: Doc, selfId?: unknown) {
  const refs = parseMbRefs(bill.mbRef);
  if (!refs.length) return;
  const measurements = registry.get('measurements');
  if (!measurements) return;
  const errors: string[] = [];
  for (const ref of refs) {
    const exact = { $regex: `^\\s*${escapeRegex(ref)}\\s*$`, $options: 'i' };
    const rows = await measurements.model.find({ deletedAt: null, mbSheet: exact }, { status: 1 }).lean<Doc[]>();
    if (!rows.length) continue;
    if (rows.some((r) => r.status !== 'Approved')) {
      errors.push(`${ref} is not fully approved in the Measurement Book yet`);
      continue;
    }
    const other = await bills.findOne({
      deletedAt: null,
      status: { $ne: 'Rejected' },
      ...(selfId ? { _id: { $ne: selfId } } : {}),
      mbRef: { $regex: `(^|[,;])\\s*${escapeRegex(ref)}\\s*([,;]|$)`, $options: 'i' },
    }).lean<Doc>();
    if (other) errors.push(`${ref} is already billed on ${billLabel(other)}`);
  }
  if (errors.length) throw ApiError.validation(errors.map((message) => ({ path: 'mbRef', message })));
}

/** Register hooks that guard a bill's MB Sheet Reference against unapproved or double-billed sheets. */
export function mbSheetHooks(bills: () => Model<any>, billLabel: (d: Doc) => string): RegisterHooks {
  return {
    beforeCreate: async (data) => {
      await checkSheets(bills(), billLabel, data);
      return data;
    },
    beforeUpdate: async (existing, patch) => {
      const merged = { ...existing, ...patch };
      const reopened = existing.status === 'Rejected' && merged.status !== 'Rejected';
      if (('mbRef' in patch && patch.mbRef !== existing.mbRef) || reopened) await checkSheets(bills(), billLabel, merged, existing._id);
      return patch;
    },
  };
}
