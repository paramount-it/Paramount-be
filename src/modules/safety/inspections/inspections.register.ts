import { defineRegister } from '../../../core/crud/register.js';
import { inspectionsFields, inspectionsMeta } from './inspections.fields.generated.js';

export const inspectionsRegister = defineRegister({ ...inspectionsMeta, fields: inspectionsFields });
