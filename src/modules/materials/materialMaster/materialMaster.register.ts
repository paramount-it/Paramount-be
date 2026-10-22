import { defineRegister } from '../../../core/crud/register.js';
import { materialMasterFields, materialMasterMeta } from './materialMaster.fields.generated.js';

export const materialMasterRegister = defineRegister({ ...materialMasterMeta, fields: materialMasterFields });
