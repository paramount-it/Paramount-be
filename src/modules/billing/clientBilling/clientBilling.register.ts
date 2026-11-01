import { defineRegister } from '../../../core/crud/register.js';
import { mbSheetHooks } from '../mbSheets.js';
import { clientBillingFields, clientBillingMeta } from './clientBilling.fields.generated.js';

export const clientBillingRegister = defineRegister({
  ...clientBillingMeta,
  fields: clientBillingFields,
  hooks: mbSheetHooks(() => clientBillingRegister.model, (d) => d.raNo || d.code),
});
