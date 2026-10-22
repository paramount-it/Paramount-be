import { defineRegister } from '../../../core/crud/register.js';
import { CLAIM_SOURCES, claimHooks, settlementFields, settlementLabel } from '../claims.js';
import { tadaFields, tadaMeta } from './tada.fields.generated.js';

const source = CLAIM_SOURCES.find((s) => s.module === 'accounts_tada')!;

export const tadaRegister = defineRegister({
  ...tadaMeta,
  fields: tadaFields,
  ownerField: 'employee',
  extraFields: settlementFields,
  hooks: claimHooks(source),
  decorate: (r) => ({ ...r, settlement: settlementLabel(r, source) }),
});
