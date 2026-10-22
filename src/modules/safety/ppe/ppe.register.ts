import { defineRegister } from '../../../core/crud/register.js';
import { ppeFields, ppeMeta } from './ppe.fields.generated.js';

export const ppeRegister = defineRegister({ ...ppeMeta, fields: ppeFields });
