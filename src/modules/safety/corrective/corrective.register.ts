import { defineRegister } from '../../../core/crud/register.js';
import { correctiveFields, correctiveMeta } from './corrective.fields.generated.js';

export const correctiveRegister = defineRegister({ ...correctiveMeta, fields: correctiveFields });
