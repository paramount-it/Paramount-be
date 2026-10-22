import { defineRegister } from '../../../core/crud/register.js';
import { lettersFields, lettersMeta } from './letters.fields.generated.js';

export const lettersRegister = defineRegister({ ...lettersMeta, fields: lettersFields });
