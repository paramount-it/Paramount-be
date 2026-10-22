import { defineRegister } from '../../../core/crud/register.js';
import { docsFields, docsMeta } from './docs.fields.generated.js';

export const docsRegister = defineRegister({ ...docsMeta, fields: docsFields });
