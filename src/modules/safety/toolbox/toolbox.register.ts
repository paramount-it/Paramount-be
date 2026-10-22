import { defineRegister } from '../../../core/crud/register.js';
import { toolboxFields, toolboxMeta } from './toolbox.fields.generated.js';

export const toolboxRegister = defineRegister({ ...toolboxMeta, fields: toolboxFields });
