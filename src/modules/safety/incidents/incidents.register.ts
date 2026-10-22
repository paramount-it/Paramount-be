import { defineRegister } from '../../../core/crud/register.js';
import { incidentsFields, incidentsMeta } from './incidents.fields.generated.js';

export const incidentsRegister = defineRegister({ ...incidentsMeta, fields: incidentsFields });
