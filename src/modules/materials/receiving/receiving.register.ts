import { defineRegister, type Ctx } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { TRANSFER, refreshStock, syncPurchase } from '../stockLedger.js';
import { receivingFields, receivingMeta } from './receiving.fields.generated.js';

type Doc = Record<string, any>;

function check(d: Doc) {
  const errors: Array<{ path: string; message: string }> = [];
  if (!d.site) errors.push({ path: 'site', message: 'Site is required' });
  if (!(Number(d.quantity) > 0)) errors.push({ path: 'quantity', message: 'Quantity must be more than 0' });
  if (d.type === TRANSFER) {
    if (!d.toSite) errors.push({ path: 'toSite', message: 'Choose the site the material is going to' });
    else if (d.toSite === d.site) errors.push({ path: 'toSite', message: 'Destination must be a different site' });
  }
  if (errors.length) throw ApiError.validation(errors);
}

const countedDelivery = (r: Doc | null | undefined) => r?.type === 'Inward' && r.status === 'Approved' && !!r.reference;

/**
 * Every stock row and purchase order a movement touches, before and after a change. An order is only reopened when
 * a delivery that used to count towards it stops counting, so orders closed by hand are left alone.
 */
async function propagate(after: Doc | null | undefined, before: Doc | null | undefined, ctx: Ctx) {
  const stock = new Map<string, [string, string]>();
  const orders = new Map<string, boolean>();
  for (const r of [after, before]) {
    if (!r) continue;
    for (const site of [r.site, r.type === TRANSFER ? r.toSite : undefined]) if (site && r.material) stock.set(`${site}|${r.material}`, [site, r.material]);
    if (r.type === 'Inward' && r.reference) orders.set(r.reference, orders.get(r.reference) || (r === before && countedDelivery(r)));
  }
  for (const [site, material] of stock.values()) await refreshStock(site, material, ctx);
  for (const [ref, reopen] of orders) await syncPurchase(ref, reopen);
}

/** Material movements at site stores; approved ones drive Site Stock and close out purchase orders. */
export const receivingRegister = defineRegister({
  ...receivingMeta,
  fields: receivingFields,
  hooks: {
    beforeCreate: (data) => {
      check(data);
      return data.type === TRANSFER ? data : { ...data, toSite: '' };
    },
    beforeUpdate: (existing, patch) => {
      const merged = { ...existing, ...patch };
      check(merged);
      return merged.type === TRANSFER ? patch : { ...patch, toSite: '' };
    },
    afterWrite: (after, before, ctx) => propagate(after, before, ctx),
    afterDelete: (deleted, ctx) => propagate(null, deleted, ctx),
  },
});
