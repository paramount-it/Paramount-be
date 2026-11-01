import { registry, type Ctx } from '../../core/crud/register.js';
import { escapeRegex } from '../../core/http/zod.js';

type Doc = Record<string, any>;

/** Movement types that add to the site in `site` (or `toSite` for a transfer), and those that take from it. */
export const MOVEMENT_IN = ['Inward', 'Return to Store'];
export const MOVEMENT_OUT = ['Issue', 'Return to Vendor'];
export const TRANSFER = 'Transfer';

const reg = (module: string) => {
  const r = registry.get(module);
  if (!r) throw new Error(`${module} register missing`);
  return r;
};
const qty = (d: Doc) => Number(d.quantity) || 0;

/** Low below the material's minimum stock, Critical below half of it (or when nothing is left). */
export function stockAlert(closing: number, minStock?: number) {
  const min = Number(minStock) || 0;
  if (closing <= 0) return 'Critical';
  if (!min) return 'OK';
  if (closing < min / 2) return 'Critical';
  return closing < min ? 'Low' : 'OK';
}

/**
 * Approved movements of `material` at `site` after `asOf` (all of them when no date is set); the opening balance
 * already covers anything up to and including that date.
 */
export async function movementTotals(site: string, material: string, asOf?: string) {
  const rows = await reg('receiving').model
    .find({ deletedAt: null, status: 'Approved', material, $or: [{ site }, { toSite: site }], ...(asOf ? { date: { $gt: asOf } } : {}) },
      { type: 1, site: 1, toSite: 1, quantity: 1 })
    .lean<Doc[]>();
  let received = 0;
  let issued = 0;
  for (const r of rows) {
    if (r.type === TRANSFER) {
      if (r.toSite === site) received += qty(r);
      if (r.site === site) issued += qty(r);
    } else if (r.site === site) {
      if (MOVEMENT_IN.includes(r.type)) received += qty(r);
      if (MOVEMENT_OUT.includes(r.type)) issued += qty(r);
    }
  }
  return { received, issued };
}

/** Received / issued / closing / alert for one stock row, from its opening balance and the movement log. */
export async function stockFigures(row: Doc) {
  const { received, issued } = await movementTotals(row.site, row.material, row.asOf || undefined);
  const closing = (Number(row.opening) || 0) + received - issued;
  const master = await reg('materials').model.findOne({ deletedAt: null, name: row.material }, { minStock: 1 }).lean<Doc>();
  return { received, issued, closing, alert: stockAlert(closing, master?.minStock) };
}

/** Brings a site's stock row for `material` up to date, creating it (opening 0) the first time stock moves there. */
export async function refreshStock(site: string | undefined, material: string | undefined, ctx: Ctx) {
  if (!site || !material) return;
  const inventory = reg('inventory');
  const row = await inventory.model.findOne({ deletedAt: null, site, material }).lean<Doc>();
  if (row) {
    await inventory.model.updateOne({ _id: row._id }, { $set: await stockFigures(row) });
    return;
  }
  const { received, issued } = await movementTotals(site, material);
  if (received || issued) await inventory.service.create({ site, material, opening: 0 }, { ...ctx, system: true });
}

/** Re-evaluates every site's alert for a material, e.g. after its minimum stock changes. */
export async function refreshMaterial(material: string | undefined) {
  if (!material) return;
  const inventory = reg('inventory');
  for (const row of await inventory.model.find({ deletedAt: null, material }).lean<Doc[]>()) {
    await inventory.model.updateOne({ _id: row._id }, { $set: await stockFigures(row) });
  }
}

/**
 * An approved Inward quoting a purchase order (`reference` = the PO number) counts towards it; once deliveries
 * cover the ordered quantity the order is marked Received. With `reopen` it goes back to Approved if they no longer do.
 */
export async function syncPurchase(reference: string | undefined, reopen = false) {
  const code = reference?.trim().toUpperCase();
  if (!code) return;
  const purchase = reg('purchase');
  const po = await purchase.model.findOne({ deletedAt: null, code }).lean<Doc>();
  if (!po || !['Approved', 'Received'].includes(po.status) || !(Number(po.quantity) > 0)) return;
  const deliveries = await reg('receiving').model
    .find({ deletedAt: null, status: 'Approved', type: 'Inward', material: po.material, reference: { $regex: `^\\s*${escapeRegex(code)}\\s*$`, $options: 'i' } }, { quantity: 1 })
    .lean<Doc[]>();
  const delivered = deliveries.reduce((s, d) => s + qty(d), 0);
  const status = delivered >= Number(po.quantity) ? 'Received' : 'Approved';
  if (status === 'Approved' && !reopen) return;
  if (status !== po.status) await purchase.model.updateOne({ _id: po._id }, { $set: { status } });
}
