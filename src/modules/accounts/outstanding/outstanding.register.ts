import { defineRegister } from '../../../core/crud/register.js';
import { outstandingFields, outstandingMeta } from './outstanding.fields.generated.js';

export const outstandingRegister = defineRegister({ ...outstandingMeta, fields: outstandingFields });
