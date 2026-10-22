import { defineRegister } from '../../../core/crud/register.js';
import { performanceFields, performanceMeta } from './performance.fields.generated.js';

export const performanceRegister = defineRegister({ ...performanceMeta, fields: performanceFields });
