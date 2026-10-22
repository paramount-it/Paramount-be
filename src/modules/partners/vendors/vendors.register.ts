import { defineRegister } from '../../../core/crud/register.js';
import { vendorsFields, vendorsMeta } from './vendors.fields.generated.js';

export const vendorsRegister = defineRegister({ ...vendorsMeta, fields: vendorsFields });
