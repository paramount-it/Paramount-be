import { defineRegister } from '../../../core/crud/register.js';
import { visitsFields, visitsMeta } from './visits.fields.generated.js';

export const visitsRegister = defineRegister({ ...visitsMeta, fields: visitsFields });
