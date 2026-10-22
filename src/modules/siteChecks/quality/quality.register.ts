import { defineRegister } from '../../../core/crud/register.js';
import { qualityFields, qualityMeta } from './quality.fields.generated.js';

export const qualityRegister = defineRegister({ ...qualityMeta, fields: qualityFields });
