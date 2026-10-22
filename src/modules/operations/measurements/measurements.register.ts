import { defineRegister } from '../../../core/crud/register.js';
import { measurementsFields, measurementsMeta } from './measurements.fields.generated.js';

export const measurementsRegister = defineRegister({ ...measurementsMeta, fields: measurementsFields });
