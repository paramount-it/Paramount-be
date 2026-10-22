import { defineRegister } from '../../../core/crud/register.js';
import { clientBillingFields, clientBillingMeta } from './clientBilling.fields.generated.js';

export const clientBillingRegister = defineRegister({ ...clientBillingMeta, fields: clientBillingFields });
