import { defineRegister } from '../../../core/crud/register.js';
import { mbSheetHooks } from '../mbSheets.js';
import { contractorBillingFields, contractorBillingMeta } from './contractorBilling.fields.generated.js';

export const contractorBillingRegister = defineRegister({
  ...contractorBillingMeta,
  fields: contractorBillingFields,
  hooks: mbSheetHooks(() => contractorBillingRegister.model, (d) => d.billNo || d.code),
});
