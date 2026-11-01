import { defineRegister } from '../../../core/crud/register.js';
import { resolveStaff } from '../../hr/employees/staffRefs.js';
import { visitsFields, visitsMeta } from './visits.fields.generated.js';

export const visitsRegister = defineRegister({
  ...visitsMeta,
  fields: visitsFields,
  hooks: {
    beforeCreate: (data) => resolveStaff(visitsFields, data),
    beforeUpdate: (existing, patch) => resolveStaff(visitsFields, patch, existing),
  },
});
