import { defineRegister } from '../../../core/crud/register.js';
import { permitsFields, permitsMeta } from './permits.fields.generated.js';

export const permitsRegister = defineRegister({ ...permitsMeta, fields: permitsFields });
