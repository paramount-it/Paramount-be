import { z } from 'zod';

/** Shared primitives used by every module schema. */
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24h)');
export const zText = (max = 200) => z.string().trim().max(max);
export const zCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, 'Invalid id');
export const zObjectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');

const emptyToUndef = (v: unknown) => (v === '' || v === null ? undefined : v);

export const zNumber = (opts: { min?: number; max?: number; int?: boolean } = {}) => {
  let n = z.coerce.number({ invalid_type_error: 'Must be a number' }).finite();
  if (opts.int) n = n.int();
  if (opts.min !== undefined) n = n.min(opts.min);
  if (opts.max !== undefined) n = n.max(opts.max);
  return z.preprocess(emptyToUndef, n);
};

export const optionalNumber = (opts: { min?: number; max?: number; int?: boolean } = {}) =>
  z.preprocess(emptyToUndef, zNumber(opts).optional());

export const zBool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());

/** Paging/sort/search shared by list endpoints. */
export const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  sort: z
    .string()
    .regex(/^-?[A-Za-z][A-Za-z0-9_]{0,40}$/)
    .optional(),
  q: z.string().trim().max(100).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
