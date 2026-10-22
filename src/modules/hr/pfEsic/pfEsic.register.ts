import { defineRegister } from '../../../core/crud/register.js';
import { pfEsicFields, pfEsicMeta } from './pfEsic.fields.generated.js';

export const pfEsicRegister = defineRegister({ ...pfEsicMeta, fields: pfEsicFields });
