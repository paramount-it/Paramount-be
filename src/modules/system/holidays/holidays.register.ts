import { defineRegister } from '../../../core/crud/register.js';
import { holidaysFields, holidaysMeta } from './holidays.fields.generated.js';

export const holidaysRegister = defineRegister({ ...holidaysMeta, fields: holidaysFields });
