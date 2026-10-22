import { defineRegister } from '../../../core/crud/register.js';
import { pfComplianceFields, pfComplianceMeta } from './pfCompliance.fields.generated.js';

export const pfComplianceRegister = defineRegister({ ...pfComplianceMeta, fields: pfComplianceFields });
