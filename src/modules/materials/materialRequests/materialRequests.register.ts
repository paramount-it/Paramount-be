import { defineRegister } from '../../../core/crud/register.js';
import { materialRequestsFields, materialRequestsMeta } from './materialRequests.fields.generated.js';

export const materialRequestsRegister = defineRegister({ ...materialRequestsMeta, fields: materialRequestsFields });
