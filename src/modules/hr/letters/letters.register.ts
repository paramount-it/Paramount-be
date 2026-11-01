import { defineRegister, registry } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { resolveStaff } from '../employees/staffRefs.js';
import { lettersFields, lettersMeta } from './letters.fields.generated.js';

type Doc = Record<string, any>;

const OFFER = 'Offer';
const OFFER_ONLY = ['Accepted', 'Declined', 'Expired'];

const recruitment = () => registry.get('recruitment')?.model;

/** Offer letters go to candidates and end Accepted / Declined / Expired; other letters end Acknowledged. */
async function check(d: Doc) {
  if (d.type === OFFER && d.status === 'Acknowledged') {
    throw ApiError.validation([{ path: 'status', message: 'An offer letter is Accepted, Declined or Expired, not Acknowledged' }]);
  }
  if (d.type !== OFFER && OFFER_ONLY.includes(d.status)) {
    throw ApiError.validation([{ path: 'status', message: `${d.status} applies to offer letters only` }]);
  }
  if (d.type !== OFFER) return { candidateRef: '' };
  const code = String(d.candidateRef ?? '').trim().toUpperCase();
  if (!code) return { candidateRef: '' };
  if (!(await recruitment()?.exists({ deletedAt: null, code }))) {
    throw ApiError.validation([{ path: 'candidateRef', message: `${code} is not in Recruitment` }]);
  }
  return { candidateRef: code };
}

/** Formal letters to employees and candidates; issuing an offer moves a Selected candidate to the Offer stage. */
export const lettersRegister = defineRegister({
  ...lettersMeta,
  fields: lettersFields,
  hooks: {
    beforeCreate: async (data) => {
      const out = { ...data, ...(await check(data)) };
      return resolveStaff(lettersFields, out);
    },
    beforeUpdate: async (existing, patch) => {
      const out = { ...patch, ...(await check({ ...existing, ...patch })) };
      return resolveStaff(lettersFields, out, existing);
    },
    afterWrite: async (after) => {
      if (after.type !== OFFER || !after.candidateRef || after.status === 'Draft') return;
      await recruitment()?.updateOne({ deletedAt: null, code: after.candidateRef, stage: 'Selected' }, { $set: { stage: 'Offer' } });
    },
  },
});
