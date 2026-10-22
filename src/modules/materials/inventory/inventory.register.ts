import { defineRegister } from '../../../core/crud/register.js';
import { inventoryFields, inventoryMeta } from './inventory.fields.generated.js';

export const inventoryRegister = defineRegister({ ...inventoryMeta, fields: inventoryFields });
