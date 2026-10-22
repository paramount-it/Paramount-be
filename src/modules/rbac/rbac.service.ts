import { cached, invalidateKeys } from '../../core/cache/cache.js';
import { ApiError } from '../../core/http/ApiError.js';
import type { AuthUser } from '../auth/auth.types.js';
import { Role } from './role.model.js';
import { ACTIONS, DEFAULT_ROLE_PERMISSIONS, MODULES, ROLE_LABELS, type Action, type PermissionSet } from './rbac.generated.js';

export const SUPER_ADMIN = 'super_admin';
/** Roles whose data is limited to their assigned sites (when the user has sites set). */
export const SITE_SCOPED_ROLES = new Set(['site_manager', 'site_supervisor', 'safety']);

const roleKey = (role: string) => `rbac:role:${role}`;

export async function getPermissions(role: string): Promise<Record<string, PermissionSet>> {
  return cached(roleKey(role), 300, async () => {
    const doc = await Role.findOne({ key: role }).lean();
    return (doc?.permissions as Record<string, PermissionSet>) ?? {};
  });
}

export async function can(user: Pick<AuthUser, 'role'> | undefined, module: string, action: Action): Promise<boolean> {
  if (!user) return false;
  if (user.role === SUPER_ADMIN) return true;
  const perms = await getPermissions(user.role);
  return Boolean(perms[module]?.[action]);
}

export async function rolesWith(module: string, action: Action): Promise<string[]> {
  const roles = await Role.find({}, { key: 1, permissions: 1 }).lean();
  return roles.filter((r) => r.key === SUPER_ADMIN || (r.permissions as any)?.[module]?.[action]).map((r) => r.key);
}

export async function listRoles() {
  const roles = await Role.find().sort({ key: 1 }).lean();
  return roles.map((r) => ({ key: r.key, label: r.label, system: r.system, permissions: r.permissions }));
}

const cleanPerms = (input: Record<string, Record<string, boolean>>) => {
  const out: Record<string, PermissionSet> = {};
  for (const [module, set] of Object.entries(input)) {
    if (!(module in MODULES)) throw ApiError.badRequest(`Unknown module "${module}"`);
    const p: PermissionSet = {};
    for (const a of ACTIONS) if (set?.[a]) p[a] = true;
    if (Object.keys(p).length) out[module] = p;
  }
  return out;
};

export async function updateRolePermissions(key: string, permissions: Record<string, Record<string, boolean>>, by: string) {
  if (key === SUPER_ADMIN) throw ApiError.forbidden('Super Admin permissions cannot be changed');
  const role = await Role.findOne({ key });
  if (!role) throw ApiError.notFound('Role not found');
  const before = role.permissions;
  role.permissions = cleanPerms(permissions);
  role.updatedBy = by;
  role.markModified('permissions');
  await role.save();
  await invalidateKeys(roleKey(key));
  return { before, after: role.permissions };
}

export async function seedRoles() {
  for (const [key, label] of Object.entries(ROLE_LABELS)) {
    const permissions = key === SUPER_ADMIN
      ? Object.fromEntries(Object.keys(MODULES).map((m) => [m, Object.fromEntries(ACTIONS.map((a) => [a, true]))]))
      : DEFAULT_ROLE_PERMISSIONS[key] ?? {};
    await Role.updateOne({ key }, { $setOnInsert: { key, label, permissions, system: true } }, { upsert: true });
    await invalidateKeys(roleKey(key));
  }
}
