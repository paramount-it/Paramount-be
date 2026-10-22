import { defineRegister } from '../../../core/crud/register.js';
import { purchaseFields, purchaseMeta } from './purchase.fields.generated.js';

export const purchaseRegister = defineRegister({ ...purchaseMeta, fields: purchaseFields });
