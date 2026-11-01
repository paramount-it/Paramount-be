import { defineRegister } from '../../../core/crud/register.js';
import { refreshMaterial } from '../stockLedger.js';
import { materialMasterFields, materialMasterMeta } from './materialMaster.fields.generated.js';

export const materialMasterRegister = defineRegister({
  ...materialMasterMeta,
  fields: materialMasterFields,
  hooks: {
    // Site Stock alerts are judged against the material's minimum stock.
    afterWrite: async (after, before) => {
      if (before && Number(before.minStock) === Number(after.minStock) && before.name === after.name) return;
      await refreshMaterial(after.name);
    },
  },
});
