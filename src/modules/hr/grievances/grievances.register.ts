import { defineRegister } from '../../../core/crud/register.js';
import { grievancesFields, grievancesMeta } from './grievances.fields.generated.js';

export const grievancesRegister = defineRegister({ ...grievancesMeta, fields: grievancesFields });
