import { defineRegister } from '../../../core/crud/register.js';
import { CLAIM_SOURCES, claimHooks, settlementFields, settlementLabel } from '../claims.js';
import { expensesFields, expensesMeta } from './expenses.fields.generated.js';

const source = CLAIM_SOURCES.find((s) => s.module === 'accounts_expenses')!;

export const expensesRegister = defineRegister({
  ...expensesMeta,
  fields: expensesFields,
  ownerField: 'raisedBy',
  extraFields: settlementFields,
  hooks: claimHooks(source),
  decorate: (r) => ({ ...r, settlement: settlementLabel(r, source) }),
});
