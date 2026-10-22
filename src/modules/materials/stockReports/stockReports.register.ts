import { defineRegister } from '../../../core/crud/register.js';
import { stockReportsFields, stockReportsMeta } from './stockReports.fields.generated.js';

export const stockReportsRegister = defineRegister({ ...stockReportsMeta, fields: stockReportsFields });
