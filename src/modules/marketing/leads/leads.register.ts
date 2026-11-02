import { defineRegister } from '../../../core/crud/register.js';
import { leadsFields, leadsMeta } from './leads.fields.generated.js';

export const leadsRegister = defineRegister({
  ...leadsMeta,
  fields: leadsFields,
  extraFields: {
    mongoose: { enquiryCode: { type: String, default: undefined }, email: { type: String, default: undefined } },
    readOnly: ['enquiryCode', 'email'],
  },
  indexes: [{ enquiryCode: 1 }],
});
