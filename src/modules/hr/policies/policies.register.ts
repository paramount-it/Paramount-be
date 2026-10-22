import { defineRegister } from '../../../core/crud/register.js';
import { policiesFields, policiesMeta } from './policies.fields.generated.js';

export const policiesRegister = defineRegister({ ...policiesMeta, fields: policiesFields });
