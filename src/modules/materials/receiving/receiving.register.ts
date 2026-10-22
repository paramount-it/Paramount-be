import { defineRegister } from '../../../core/crud/register.js';
import { receivingFields, receivingMeta } from './receiving.fields.generated.js';

export const receivingRegister = defineRegister({ ...receivingMeta, fields: receivingFields });
