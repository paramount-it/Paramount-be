import { z } from 'zod';
import { defineRegister } from '../../../core/crud/register.js';
import { zCode } from '../../../core/http/zod.js';
import { siteOperationsFields, siteOperationsMeta } from './siteOperations.fields.generated.js';

const zPhoto = z.object({
  assetId: zCode.optional(),
  url: z.string().url().max(500).regex(/^https:\/\//).optional(),
  caption: z.string().trim().max(120).default(''),
}).refine((p) => p.assetId || p.url, 'Photo needs an upload or a URL');

export const siteOperationsRegister = defineRegister({
  ...siteOperationsMeta,
  fields: siteOperationsFields,
  extraFields: {
    zod: { photos: z.array(zPhoto).max(20).optional() },
    mongoose: { photos: { type: [{ _id: false, assetId: String, url: String, caption: String }], default: undefined } },
  },
});
