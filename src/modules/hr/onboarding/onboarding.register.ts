import { defineRegister, registry } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { Employee } from '../employees/employee.model.js';
import { onboardingFields, onboardingMeta } from './onboarding.fields.generated.js';

type Doc = Record<string, any>;

const recruitment = () => {
  const r = registry.get('recruitment');
  if (!r) throw new Error('recruitment register missing');
  return r.model;
};

/** A linked candidate must exist in Recruitment and be onboarded only once; their name fills an empty joinee name. */
async function checkCandidate(d: Doc, selfId?: unknown) {
  const code = String(d.candidateRef ?? '').trim().toUpperCase();
  if (!code) return { candidateRef: '' };
  const candidate = await recruitment().findOne({ deletedAt: null, code }, { candidate: 1 }).lean<Doc>();
  if (!candidate) throw ApiError.validation([{ path: 'candidateRef', message: `${code} is not in Recruitment` }]);
  const other = await onboardingRegister.model
    .findOne({ deletedAt: null, candidateRef: code, ...(selfId ? { _id: { $ne: selfId } } : {}) }, { code: 1 })
    .lean<Doc>();
  if (other) throw ApiError.conflict(`${candidate.candidate} is already being onboarded (${other.code})`);
  return { candidateRef: code, ...(String(d.employee ?? '').trim() ? {} : { employee: candidate.candidate }) };
}

/** Joining formalities for new joinees; completing onboarding marks the linked candidate Joined in Recruitment. */
export const onboardingRegister = defineRegister({
  ...onboardingMeta,
  fields: onboardingFields,
  hooks: {
    beforeCreate: async (data) => ({ ...data, ...(await checkCandidate(data)) }),
    beforeUpdate: async (existing, patch) => {
      if (patch.employeeRef && patch.employeeRef !== existing.employeeRef) {
        const code = String(patch.employeeRef).trim().toUpperCase();
        if (!(await Employee.exists({ deletedAt: null, code }))) throw ApiError.validation([{ path: 'employeeRef', message: `${code} is not an employee` }]);
        patch = { ...patch, employeeRef: code };
      }
      if (!('candidateRef' in patch) || patch.candidateRef === existing.candidateRef) return patch;
      return { ...patch, ...(await checkCandidate({ ...existing, ...patch }, existing._id)) };
    },
    afterWrite: async (after, before) => {
      if (after.status !== 'Completed' || !after.candidateRef) return;
      if (before?.status === 'Completed' && before.candidateRef === after.candidateRef) return;
      await recruitment().updateOne({ deletedAt: null, code: after.candidateRef }, { $set: { stage: 'Joined', status: 'Closed' } });
    },
  },
});
