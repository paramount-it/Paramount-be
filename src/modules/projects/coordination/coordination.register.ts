import { defineRegister } from '../../../core/crud/register.js';
import { coordinationFields, coordinationMeta } from './coordination.fields.generated.js';

export const coordinationRegister = defineRegister({ ...coordinationMeta, fields: coordinationFields });
