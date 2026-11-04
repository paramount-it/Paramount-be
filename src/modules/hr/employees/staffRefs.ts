import { ApiError } from '../../../core/http/ApiError.js';
import type { FieldDef } from '../../../core/crud/fields.js';
import { Employee } from './employee.model.js';

type Doc = Record<string, any>;

/** Role labels allowed per position; the ERP's data/staffRoles.js holds the same lists. */
export const MANAGER_ROLES = ['Site Manager', 'Operation Manager', 'Super Admin'];
export const COORDINATOR_ROLES = ['Project Coordinator'];

/** Employee statuses that can still be assigned to a position. */
const ASSIGNABLE = ['Active', 'On Leave'];

/**
 * Register fields holding a person (`staff` set) must name an employee in one of the allowed roles. The stored name
 * always comes from the employee record and the employee code is kept in `staff.idKey`; required positions are checked
 * here rather than in the request schema, so either the name or the code may be sent. Positions an update leaves
 * unchanged are not re-checked, so a record keeps someone who has since left until it is changed.
 * With `allowOther`, a name sent without a code is kept as typed (outside parties such as subcontractors).
 */
export async function resolveStaff(fields: FieldDef[], patch: Doc, existing?: Doc) {
  const out = { ...patch };
  for (const f of fields) {
    if (!f.staff) continue;
    const { idKey, roles } = f.staff;
    const touched = f.key in patch || idKey in patch;
    if (!touched && (existing || !f.required)) continue;
    const id = patch[idKey] || undefined;
    const name = typeof patch[f.key] === 'string' ? patch[f.key].trim() : patch[f.key];
    if (existing && (id ? id === existing[idKey] : name === existing[f.key])) {
      out[f.key] = existing[f.key];
      out[idKey] = existing[idKey];
      continue;
    }
    if (!id && !name) {
      if (f.required) throw ApiError.validation([{ path: f.key, message: `${f.label} is required` }]);
      out[f.key] = '';
      out[idKey] = '';
      continue;
    }
    if (!id && f.staff.allowOther) {
      out[f.key] = name;
      out[idKey] = '';
      continue;
    }
    const emp = await Employee.findOne(
      { deletedAt: null, status: { $in: ASSIGNABLE }, ...(roles?.length ? { role: { $in: roles } } : {}), ...(id ? { code: id } : { name }) },
      { code: 1, name: 1 },
    ).lean();
    if (!emp) {
      throw ApiError.validation([{ path: f.key, message: `Choose an active ${roles?.length ? roles.join(' / ') : 'employee'} from the employee list` }]);
    }
    out[f.key] = emp.name;
    out[idKey] = emp.code;
  }
  return out;
}
