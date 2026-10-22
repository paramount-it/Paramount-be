import { defineRegister } from '../../../core/crud/register.js';
import { manpowerFields, manpowerMeta } from './manpower.fields.generated.js';

export const manpowerRegister = defineRegister({ ...manpowerMeta, fields: manpowerFields });
