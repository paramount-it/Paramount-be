import { defineRegister } from '../../../core/crud/register.js';
import { invoicesFields, invoicesMeta } from './invoices.fields.generated.js';

export const invoicesRegister = defineRegister({ ...invoicesMeta, fields: invoicesFields });
