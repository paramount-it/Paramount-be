import { defineRegister } from '../../../core/crud/register.js';
import { housekeepingFields, housekeepingMeta } from './housekeeping.fields.generated.js';

export const housekeepingRegister = defineRegister({ ...housekeepingMeta, fields: housekeepingFields });
