import { defineRegister } from '../../../core/crud/register.js';
import { budgetCostFields, budgetCostMeta } from './budgetCost.fields.generated.js';

export const budgetCostRegister = defineRegister({ ...budgetCostMeta, fields: budgetCostFields });
