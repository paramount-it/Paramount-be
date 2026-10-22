import { ApiError } from '../../core/http/ApiError.js';
import { nextCode } from '../../core/db/counter.js';
import { escapeRegex } from '../../core/http/zod.js';
import { generatePassword, hashPassword, passwordProblems } from '../../core/security/password.js';
import { forgetAuthUser } from '../../core/middleware/auth.js';
import type { Ctx } from '../../core/crud/register.js';
import { recordAudit } from '../audit/audit.service.js';
import { Role } from '../rbac/role.model.js';
import { SUPER_ADMIN } from '../rbac/rbac.service.js';
import { revokeAllSessions } from '../auth/auth.service.js';
import { Employee } from '../hr/employees/employee.model.js';
import { User } from './user.model.js';

export interface UserInput {
  name: string;
  email: string;
  role: string;
  employeeId?: string;
  sites?: string[];
  status?: 'Active' | 'Disabled';
  password?: string;
}

async function checkRole(role: string, ctx: Ctx) {
  if (!(await Role.exists({ key: role }))) throw ApiError.validation([{ path: 'role', message: 'Unknown role' }]);
  if (role === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden('Only a Super Admin can grant Super Admin');
}

async function employeeLink(employeeId?: string) {
  if (!employeeId) return { employeeId: undefined, employeeName: undefined };
  const e = await Employee.findOne({ code: employeeId, deletedAt: null }, { code: 1, name: 1 }).lean();
  if (!e) throw ApiError.validation([{ path: 'employeeId', message: 'Employee not found' }]);
  return { employeeId: e.code, employeeName: e.name };
}

export async function listUsers(q: { page: number; limit: number; q?: string; role?: string; status?: string }) {
  const filter: Record<string, unknown> = { deletedAt: null };
  if (q.role) filter.role = q.role;
  if (q.status) filter.status = q.status;
  if (q.q) filter.$or = ['name', 'email', 'code', 'employeeName'].map((k) => ({ [k]: { $regex: escapeRegex(q.q!), $options: 'i' } }));
  const [items, total] = await Promise.all([
    User.find(filter).sort({ name: 1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    User.countDocuments(filter),
  ]);
  return { items: items.map((u) => u.toJSON()), total };
}

export async function createUser(input: UserInput, ctx: Ctx) {
  await checkRole(input.role, ctx);
  if (await User.exists({ email: input.email.toLowerCase() })) throw ApiError.conflict('A user with this email already exists');
  const temporaryPassword = input.password ?? generatePassword();
  const problems = passwordProblems(temporaryPassword, input.email);
  if (problems.length) throw ApiError.validation(problems.map((message) => ({ path: 'password', message })));
  const user = await User.create({
    code: await nextCode('U'), name: input.name, email: input.email, role: input.role, sites: input.sites ?? [],
    status: input.status ?? 'Active', passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true,
    ...(await employeeLink(input.employeeId)), createdBy: ctx.user?.id,
  });
  await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Created user', entity: user.code, detail: `${user.email} · ${user.role}`, ip: ctx.ip, requestId: ctx.requestId });
  return { user: user.toJSON(), temporaryPassword: input.password ? undefined : temporaryPassword };
}

export async function updateUser(code: string, patch: Partial<UserInput>, ctx: Ctx) {
  const user = await User.findOne({ code, deletedAt: null });
  if (!user) throw ApiError.notFound('User not found');
  if (user.role === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden('Only a Super Admin can edit a Super Admin');
  if (patch.role && patch.role !== user.role) await checkRole(patch.role, ctx);
  if (code === ctx.user?.id && (patch.status === 'Disabled' || (patch.role && patch.role !== user.role))) {
    throw ApiError.badRequest('You cannot disable yourself or change your own role');
  }
  const before = user.toJSON();
  if (patch.name) user.name = patch.name;
  if (patch.role) user.role = patch.role;
  if (patch.sites) user.sites = patch.sites;
  if (patch.status) user.status = patch.status;
  if (patch.employeeId !== undefined) Object.assign(user, await employeeLink(patch.employeeId || undefined));
  const securityChange = patch.role !== undefined && patch.role !== before.role || patch.status === 'Disabled';
  if (securityChange) user.tokenVersion += 1;
  user.updatedBy = ctx.user?.id;
  await user.save();
  await forgetAuthUser(code);
  await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Updated user', entity: code, before, after: user.toJSON(), ip: ctx.ip, requestId: ctx.requestId });
  return user.toJSON();
}

export async function resetPassword(code: string, ctx: Ctx) {
  const user = await User.findOne({ code, deletedAt: null });
  if (!user) throw ApiError.notFound('User not found');
  if (user.role === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden();
  const temporaryPassword = generatePassword();
  user.passwordHash = await hashPassword(temporaryPassword);
  user.mustChangePassword = true;
  user.failedLogins = 0;
  user.lockUntil = null;
  await user.save();
  await revokeAllSessions(code);
  await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Reset password', entity: code, ip: ctx.ip, requestId: ctx.requestId });
  return { temporaryPassword };
}

export async function unlockUser(code: string, ctx: Ctx) {
  const res = await User.updateOne({ code, deletedAt: null }, { failedLogins: 0, lockUntil: null });
  if (!res.matchedCount) throw ApiError.notFound('User not found');
  await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Unlocked account', entity: code, ip: ctx.ip, requestId: ctx.requestId });
}

export async function deleteUser(code: string, ctx: Ctx) {
  if (code === ctx.user?.id) throw ApiError.badRequest('You cannot delete your own account');
  const user = await User.findOne({ code, deletedAt: null });
  if (!user) throw ApiError.notFound('User not found');
  if (user.role === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden();
  user.deletedAt = new Date();
  user.status = 'Disabled';
  user.email = `deleted+${user.code}+${user.email}`;
  user.tokenVersion += 1;
  await user.save();
  await forgetAuthUser(code);
  await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Deleted user', entity: code, ip: ctx.ip, requestId: ctx.requestId });
}
