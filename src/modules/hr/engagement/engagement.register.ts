import { defineRegister } from '../../../core/crud/register.js';
import { engagementFields, engagementMeta } from './engagement.fields.generated.js';

export const engagementRegister = defineRegister({ ...engagementMeta, fields: engagementFields });
