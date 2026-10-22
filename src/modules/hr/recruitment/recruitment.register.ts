import { defineRegister } from '../../../core/crud/register.js';
import { recruitmentFields, recruitmentMeta } from './recruitment.fields.generated.js';

export const recruitmentRegister = defineRegister({ ...recruitmentMeta, fields: recruitmentFields });
