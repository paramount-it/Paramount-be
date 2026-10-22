import { defineRegister } from '../../../core/crud/register.js';
import { bankFields, bankMeta } from './bank.fields.generated.js';

export const bankRegister = defineRegister({ ...bankMeta, fields: bankFields });
