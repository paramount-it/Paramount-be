import { defineRegister } from '../../../core/crud/register.js';
import { wastageFields, wastageMeta } from './wastage.fields.generated.js';

export const wastageRegister = defineRegister({ ...wastageMeta, fields: wastageFields });
