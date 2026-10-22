import { defineRegister } from '../../../core/crud/register.js';
import { resolveStaff } from '../../hr/employees/staffRefs.js';
import { drawingsFields, drawingsMeta } from './drawings.fields.generated.js';

export const drawingsRegister = defineRegister({
  ...drawingsMeta,
  fields: drawingsFields,
  hooks: {
    beforeCreate: (data) => resolveStaff(drawingsFields, data),
    beforeUpdate: (existing, patch) => resolveStaff(drawingsFields, patch, existing),
  },
});
