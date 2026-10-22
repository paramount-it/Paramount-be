import { defineRegister } from '../../../core/crud/register.js';
import { equipmentFields, equipmentMeta } from './equipment.fields.generated.js';

export const equipmentRegister = defineRegister({ ...equipmentMeta, fields: equipmentFields });
