import { registry } from '../../../core/crud/register.js';
import { CLAIM_SOURCES, settlementLabel } from '../../accounts/claims.js';
import { attendanceRegister } from '../attendance/attendance.register.js';
import { daysInMonth } from '../time.js';

/** Attendance rows of one employee for a month, oldest first. */
export async function attendanceMonth(employeeName: string, month: string) {
  const rows = await attendanceRegister.model
    .find({ employee: employeeName, deletedAt: null, date: { $gte: `${month}-01`, $lte: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` } })
    .sort({ date: 1 })
    .lean();
  return rows.map((r) => attendanceRegister.service.present(r, false));
}

/** Expense and TA/DA claims raised by one employee, newest first, with their salary settlement. */
export async function claimsOf(employeeName: string, from?: string, to?: string) {
  const out: Record<string, unknown>[] = [];
  for (const src of CLAIM_SOURCES) {
    const reg = registry.get(src.module);
    if (!reg) continue;
    const rows = await reg.model
      .find({ [src.claimant]: employeeName, deletedAt: null, ...(from || to ? { date: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {}) })
      .sort({ date: -1 })
      .limit(500)
      .lean<Record<string, any>[]>();
    for (const r of rows) {
      out.push({ id: r.code, kind: src.kind, date: r.date, title: src.title(r), detail: src.detail(r), amount: Number(r.amount) || 0, status: r.status, settlement: settlementLabel(r, src) });
    }
  }
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
