import { defineRegister } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { escapeRegex } from '../../../core/http/zod.js';
import { invoicesFields, invoicesMeta } from './invoices.fields.generated.js';

type Doc = Record<string, any>;

const exactly = (s: string) => ({ $regex: `^\\s*${escapeRegex(s.trim())}\\s*$`, $options: 'i' });

/** One party never issues the same invoice number twice, so a repeat is the same invoice entered again. */
async function rejectDuplicate(d: Doc, selfId?: unknown) {
  if (!d.number || !d.party) return;
  const dup = await invoicesRegister.model.findOne({
    deletedAt: null,
    type: d.type,
    number: exactly(String(d.number)),
    party: exactly(String(d.party)),
    ...(selfId ? { _id: { $ne: selfId } } : {}),
  }, { code: 1 }).lean<Doc>();
  if (dup) throw ApiError.conflict(`Invoice ${String(d.number).trim()} from ${String(d.party).trim()} is already recorded as ${dup.code}`);
}

export const invoicesRegister = defineRegister({
  ...invoicesMeta,
  fields: invoicesFields,
  hooks: {
    beforeCreate: async (data) => {
      await rejectDuplicate(data);
      return data;
    },
    beforeUpdate: async (existing, patch) => {
      if (['number', 'party', 'type'].some((k) => k in patch && patch[k] !== existing[k])) await rejectDuplicate({ ...existing, ...patch }, existing._id);
      return patch;
    },
  },
});
