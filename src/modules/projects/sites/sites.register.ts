import { defineRegister } from '../../../core/crud/register.js';
import { resolveStaff } from '../../hr/employees/staffRefs.js';
import { sitesFields, sitesMeta } from './sites.fields.generated.js';

export const sitesRegister = defineRegister({
  ...sitesMeta,
  fields: sitesFields,
  siteField: 'name',
  hooks: {
    beforeCreate: (data) => resolveStaff(sitesFields, data),
    beforeUpdate: (existing, patch) => resolveStaff(sitesFields, patch, existing),
  },
});
