import { defineRegister } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { stockFigures } from '../stockLedger.js';
import { inventoryFields, inventoryMeta } from './inventory.fields.generated.js';

type Doc = Record<string, any>;

/** Kept by the server from the Receiving / Issue log; anything sent for them is ignored. */
const CALCULATED = ['received', 'issued', 'closing', 'alert'];
const withoutCalculated = (d: Doc) => Object.fromEntries(Object.entries(d).filter(([k]) => !CALCULATED.includes(k)));

/**
 * One row per site and material. Users own the opening balance and the date it was counted on (`asOf`);
 * received, issued, closing and alert follow from approved movements after that date.
 */
export const inventoryRegister = defineRegister({
  ...inventoryMeta,
  fields: inventoryFields,
  hooks: {
    beforeCreate: async (data) => {
      const row = withoutCalculated(data);
      const dup = await inventoryRegister.model.exists({ deletedAt: null, site: row.site, material: row.material });
      if (dup) throw ApiError.conflict(`${row.material} already has a stock row at ${row.site} — edit its opening balance instead`);
      return { ...row, ...(await stockFigures(row)) };
    },
    beforeUpdate: async (existing, patch) => {
      const next = withoutCalculated(patch);
      const merged = { ...existing, ...next };
      if ((next.site && next.site !== existing.site) || (next.material && next.material !== existing.material)) {
        const dup = await inventoryRegister.model.exists({ deletedAt: null, site: merged.site, material: merged.material, _id: { $ne: existing._id } });
        if (dup) throw ApiError.conflict(`${merged.material} already has a stock row at ${merged.site}`);
      }
      return { ...next, ...(await stockFigures(merged)) };
    },
  },
});
