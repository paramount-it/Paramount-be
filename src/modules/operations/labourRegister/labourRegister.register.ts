import { defineRegister } from '../../../core/crud/register.js';
import { labourRegisterFields, labourRegisterMeta } from './labourRegister.fields.generated.js';

export const labourRegisterRegister = defineRegister({ ...labourRegisterMeta, fields: labourRegisterFields });
