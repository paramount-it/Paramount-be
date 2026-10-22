import { defineRegister } from '../../../core/crud/register.js';
import { contractorsFields, contractorsMeta } from './contractors.fields.generated.js';

export const contractorsRegister = defineRegister({ ...contractorsMeta, fields: contractorsFields });
