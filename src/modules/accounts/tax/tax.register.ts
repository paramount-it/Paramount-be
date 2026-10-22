import { defineRegister } from '../../../core/crud/register.js';
import { taxFields, taxMeta } from './tax.fields.generated.js';

export const taxRegister = defineRegister({ ...taxMeta, fields: taxFields });
