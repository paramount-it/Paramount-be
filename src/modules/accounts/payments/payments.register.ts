import { defineRegister } from '../../../core/crud/register.js';
import { paymentsFields, paymentsMeta } from './payments.fields.generated.js';

export const paymentsRegister = defineRegister({ ...paymentsMeta, fields: paymentsFields });
