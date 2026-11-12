import { defineRegister } from '../../../core/crud/register.js';
import { grievancesFields, grievancesMeta } from './grievances.fields.generated.js';

export const GRIEVANCE_CATEGORIES = grievancesFields.find((f) => f.key === 'category')!.options!;

export const grievancesRegister = defineRegister({ ...grievancesMeta, fields: grievancesFields, ownerField: 'employee' });
