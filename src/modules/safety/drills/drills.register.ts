import { defineRegister } from '../../../core/crud/register.js';
import { drillsFields, drillsMeta } from './drills.fields.generated.js';

export const drillsRegister = defineRegister({ ...drillsMeta, fields: drillsFields });
