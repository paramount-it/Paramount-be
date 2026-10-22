import { defineRegister } from '../../../core/crud/register.js';
import { leadsFields, leadsMeta } from './leads.fields.generated.js';

export const leadsRegister = defineRegister({ ...leadsMeta, fields: leadsFields });
