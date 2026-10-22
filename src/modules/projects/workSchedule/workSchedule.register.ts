import { defineRegister } from '../../../core/crud/register.js';
import { workScheduleFields, workScheduleMeta } from './workSchedule.fields.generated.js';

export const workScheduleRegister = defineRegister({ ...workScheduleMeta, fields: workScheduleFields });
