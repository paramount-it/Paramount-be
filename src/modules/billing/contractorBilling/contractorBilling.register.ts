import { defineRegister } from '../../../core/crud/register.js';
import { contractorBillingFields, contractorBillingMeta } from './contractorBilling.fields.generated.js';

export const contractorBillingRegister = defineRegister({ ...contractorBillingMeta, fields: contractorBillingFields });
