import { defineRegister } from '../../../core/crud/register.js';
import { documentsFields, documentsMeta } from './documents.fields.generated.js';

export const documentsRegister = defineRegister({ ...documentsMeta, fields: documentsFields });
