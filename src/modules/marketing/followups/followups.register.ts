import { defineRegister } from '../../../core/crud/register.js';
import { followupsFields, followupsMeta } from './followups.fields.generated.js';

export const followupsRegister = defineRegister({ ...followupsMeta, fields: followupsFields });
