import { z } from 'zod';
import { ApiError } from '../../core/http/ApiError.js';
import type { Ctx, RegisterHooks } from '../../core/crud/register.js';
import { monthLabel } from '../hr/payroll/payroll.engine.js';

export const SALARY_PAYOUT = 'With salary';
export const DIRECT_PAYOUT = 'Direct to vendor';

/** Settlement bookkeeping shared by Expenses and TA/DA — written only by payroll (ctx.system). */
export const settlementFields = {
  zod: { settledIn: z.string().optional(), settledMonth: z.string().optional(), settledOn: z.string().optional() },
  mongoose: { settledIn: { type: String, index: true }, settledMonth: String, settledOn: String },
  readOnly: ['settledIn', 'settledMonth', 'settledOn'],
};

type Doc = Record<string, any>;

export interface ClaimSource {
  module: 'accounts_expenses' | 'accounts_tada';
  kind: 'Expense' | 'TA / DA';
  claimant: string;
  title: (r: Doc) => string;
  detail: (r: Doc) => string;
  paidWithSalary: (r: Doc) => boolean;
}

export const CLAIM_SOURCES: ClaimSource[] = [
  {
    module: 'accounts_tada', kind: 'TA / DA', claimant: 'employee', title: (r) => r.purpose,
    detail: (r) => `${r.from || '—'} → ${r.to || '—'}${r.mode ? ` · ${r.mode}` : ''}`, paidWithSalary: () => true,
  },
  {
    module: 'accounts_expenses', kind: 'Expense', claimant: 'raisedBy', title: (r) => r.description,
    detail: (r) => `${r.category}${r.site ? ` · ${r.site}` : ''}`, paidWithSalary: (r) => r.payout !== DIRECT_PAYOUT && !!r.raisedBy,
  },
];

export function settlementLabel(r: Doc, src: ClaimSource) {
  if (r.settledMonth) return `Paid with ${monthLabel(r.settledMonth)} salary`;
  if (!src.paidWithSalary(r)) return r.status === 'Paid' ? 'Paid directly' : '—';
  return r.status === 'Approved' ? 'Due with next salary' : '—';
}

/** Salary-reimbursed claims become Paid only through payroll; settled claims are frozen. */
export function claimHooks(src: ClaimSource): RegisterHooks {
  return {
    beforeCreate(data: Doc, ctx: Ctx) {
      if (data.status === 'Paid' && src.paidWithSalary(data) && !ctx.system) {
        throw ApiError.badRequest('Salary-reimbursed claims turn Paid automatically when HR pays the payslip');
      }
      if (src.module === 'accounts_tada' && (data.travel || data.daily) && !data.amount) data.amount = (Number(data.travel) || 0) + (Number(data.daily) || 0);
    },
    beforeUpdate(existing: Doc, patch: Doc, ctx: Ctx) {
      if (ctx.system) return;
      if (existing.settledIn) throw ApiError.conflict(`This claim was settled with payslip ${existing.settledIn} and can no longer be changed`);
      const next = { ...existing, ...patch };
      if (patch.status === 'Paid' && src.paidWithSalary(next)) {
        throw ApiError.badRequest('Salary-reimbursed claims turn Paid automatically when HR pays the payslip');
      }
    },
    beforeDelete(existing: Doc) {
      if (existing.settledIn) throw ApiError.conflict('Settled claims cannot be deleted');
    },
  };
}
