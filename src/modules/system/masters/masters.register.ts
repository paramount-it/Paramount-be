import { defineRegister } from '../../../core/crud/register.js';
import { mastersFields, mastersMeta } from './masters.fields.generated.js';

export const mastersRegister = defineRegister({ ...mastersMeta, fields: mastersFields });
