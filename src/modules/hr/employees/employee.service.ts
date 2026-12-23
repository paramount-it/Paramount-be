import mongoose from 'mongoose';
import { ApiError } from '../../../core/http/ApiError.js';
import { escapeRegex } from '../../../core/http/zod.js';
import { nextCode } from '../../../core/db/counter.js';
import { blindIndex, decryptField, encryptField, maskAadhaar, maskAccount, maskPan, maskTail } from '../../../core/security/fieldCrypto.js';
import { generatePassword, hashPassword, passwordProblems } from '../../../core/security/password.js';
import { forgetAuthUser } from '../../../core/middleware/auth.js';
import { invalidateTags } from '../../../core/cache/cache.js';
import { bus } from '../../../core/events.js';
import type { Ctx } from '../../../core/crud/register.js';
import { recordAudit } from '../../audit/audit.service.js';
import { can, SITE_SCOPED_ROLES, SUPER_ADMIN } from '../../rbac/rbac.service.js';
import { Role } from '../../rbac/role.model.js';
import { ROLE_LABELS } from '../../rbac/rbac.generated.js';
import { User } from '../../users/user.model.js';
import { Employee, EMPLOYEE_SENSITIVE } from './employee.model.js';
import type { EmployeeInput } from './employee.schema.js';

type Doc = Record<string, any>;
const MASKS: Record<string, (v?: string) => string> = {
  aadhaar: maskAadhaar, pan: maskPan, accountNo: maskAccount, passport: (v) => maskTail(v, 3, 'XXXXX'), drivingLicence: (v) => maskTail(v, 4, 'XXXX'),
};

export function presentEmployee(d: Doc | null, reveal: boolean) {
  if (!d) return null;
  const { _id, __v, code, deletedAt, aadhaarIdx, ...rest } = d;
  void _id; void __v; void deletedAt; void aadhaarIdx;
  for (const k of EMPLOYEE_SENSITIVE) {
    if (!rest[k]) continue;
    const plain = decryptField(rest[k]);
    rest[k] = reveal ? plain : MASKS[k](plain);
  }
  return { id: code, ...rest };
}

function encryptPii(d: Doc) {
  if (typeof d.aadhaar === 'string' && d.aadhaar && !d.aadhaar.startsWith('enc:')) d.aadhaarIdx = blindIndex(d.aadhaar);
  for (const k of EMPLOYEE_SENSITIVE) if (typeof d[k] === 'string' && d[k]) d[k] = encryptField(d[k]);
  return d;
}

async function siteScope(ctx: Ctx): Promise<Doc> {
  const f: Doc = { deletedAt: null };
  const u = ctx.user;
  if (u && !ctx.system && u.role !== SUPER_ADMIN && SITE_SCOPED_ROLES.has(u.role) && u.sites.length) f.site = { $in: u.sites };
  return f;
}

const SUPER_ADMIN_LABEL = ROLE_LABELS[SUPER_ADMIN];
const actsAsSuperAdmin = (ctx: Ctx) => Boolean(ctx.system) || ctx.user?.role === SUPER_ADMIN;

async function isSuperAdminRecord(emp: Doc) {
  if (emp.role === SUPER_ADMIN_LABEL) return true;
  return Boolean(emp.userId && (await User.exists({ code: emp.userId, role: SUPER_ADMIN })));
}

/** Super Admin records can be viewed by HR but changed only by another Super Admin. */
async function guardSuperAdmin(emp: Doc | null, ctx: Ctx, nextRole?: string) {
  if (actsAsSuperAdmin(ctx)) return;
  if (nextRole === SUPER_ADMIN_LABEL || (emp && (await isSuperAdminRecord(emp)))) {
    throw ApiError.forbidden('Only a Super Admin can add or change a Super Admin');
  }
}

function kycCheck(d: Doc) {
  if (d.kyc === 'Verified' && (!d.aadhaar || !d.pan)) throw ApiError.validation([{ path: 'kyc', message: 'Aadhaar and PAN are needed to mark KYC as Verified' }]);
}

async function assertUniqueAadhaar(aadhaar: string | undefined, exceptId?: unknown) {
  if (!aadhaar) return;
  const dup = await Employee.exists({ aadhaarIdx: blindIndex(aadhaar), deletedAt: null, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
  if (dup) throw ApiError.conflict('Another employee already has this Aadhaar number');
}

export async function listEmployees(q: Doc & { page: number; limit: number }, ctx: Ctx) {
  const f = await siteScope(ctx);
  for (const k of ['status', 'dept', 'role']) if (q[k]) f[k] = q[k];
  if (q.site) f.site = f.site?.$in && !f.site.$in.includes(q.site) ? '__none__' : q.site;
  if (q.q) f.$or = ['name', 'code', 'email', 'designation', 'phone'].map((k) => ({ [k]: { $regex: escapeRegex(q.q), $options: 'i' } }));
  const reveal = await can(ctx.user, 'employees', 'edit');
  const [items, total] = await Promise.all([
    Employee.find(f).sort({ code: 1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    Employee.countDocuments(f),
  ]);
  const userIds = items.map((d) => d.userId).filter(Boolean);
  const users = userIds.length
    ? await User.find({ code: { $in: userIds } }, { code: 1, email: 1, role: 1, status: 1, mustChangePassword: 1, passwordChangedAt: 1, lastLoginAt: 1 }).lean()
    : [];
  const byCode = new Map(users.map((u) => [u.code, u]));
  const accounts = await appAccounts(items.map((d) => d.code));
  return { items: items.map((d) => ({ ...presentEmployee(d, reveal)!, ...loginSummary(d.userId ? byCode.get(d.userId) : undefined), ...accounts.get(d.code) })), total };
}

/** Whether each employee has an account that can be deleted, and when a pending deletion takes effect. */
async function appAccounts(codes: string[]) {
  const users = await User.find({ employeeId: { $in: codes }, deletedAt: null }, { employeeId: 1, deletionDueAt: 1 }).lean();
  return new Map(users.map((u) => [u.employeeId!, { hasAccount: true, accountDeletionDueAt: u.deletionDueAt ?? null }]));
}

/** Flat login fields the ERP employee screens render (badge, username, first-login state). */
function loginSummary(u: Doc | undefined) {
  if (!u) return { loginEnabled: false };
  return {
    loginEnabled: u.status === 'Active',
    username: u.email,
    loginRole: u.role,
    mustChangePassword: u.mustChangePassword,
    passwordSetOn: u.passwordChangedAt ? new Date(u.passwordChangedAt).toISOString().slice(0, 10) : undefined,
    lastLoginAt: u.lastLoginAt,
  };
}

export async function getEmployeeDoc(code: string, ctx: Ctx) {
  const doc = await Employee.findOne({ ...(await siteScope(ctx)), code }).lean();
  if (!doc) throw ApiError.notFound(`Employee ${code} not found`);
  return doc;
}

export async function getEmployee(code: string, ctx: Ctx) {
  const doc = await getEmployeeDoc(code, ctx);
  const user = doc.userId ? await User.findOne({ code: doc.userId }, { email: 1, role: 1, status: 1, lastLoginAt: 1, mustChangePassword: 1, passwordChangedAt: 1 }).lean() : null;
  return {
    ...presentEmployee(doc, await can(ctx.user, 'employees', 'edit')),
    ...loginSummary(user ?? undefined),
    ...(await appAccounts([code])).get(code),
    login: user ? { userId: doc.userId, username: user.email, role: user.role, status: user.status, lastLoginAt: user.lastLoginAt, mustChangePassword: user.mustChangePassword, passwordSetOn: user.passwordChangedAt } : null,
  };
}

async function createLogin(emp: Doc, input: EmployeeInput, ctx: Ctx, session: mongoose.ClientSession) {
  const role = input.loginRole ?? 'employee';
  if (!(await Role.exists({ key: role }))) throw ApiError.validation([{ path: 'loginRole', message: 'Unknown role' }]);
  if (role === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden('Only a Super Admin can grant Super Admin');
  if (await User.exists({ email: emp.email })) throw ApiError.conflict('A login with this email already exists');
  const temporaryPassword = input.password || generatePassword();
  const problems = passwordProblems(temporaryPassword, emp.email);
  if (problems.length) throw ApiError.validation(problems.map((message) => ({ path: 'password', message })));
  const code = await nextCode('U', session);
  await User.create(
    [{ code, email: emp.email, name: emp.name, role, employeeId: emp.code, employeeName: emp.name, sites: emp.site ? [emp.site] : [], passwordHash: await hashPassword(temporaryPassword), passwordChangedAt: new Date(), mustChangePassword: true, createdBy: ctx.user?.id }],
    { session },
  );
  return { userId: code, temporaryPassword: input.password ? undefined : temporaryPassword };
}

export async function createEmployee(input: EmployeeInput, ctx: Ctx) {
  await guardSuperAdmin(null, ctx, input.role);
  kycCheck(input);
  await assertUniqueAadhaar(input.aadhaar);
  if (await Employee.exists({ email: input.email, deletedAt: null })) throw ApiError.conflict('An employee with this email already exists');
  const { loginEnabled, loginRole, password, ...data } = input;
  void loginRole; void password;
  let result: { employee: Doc; temporaryPassword?: string } | undefined;
  await mongoose.connection.transaction(async (session) => {
    const code = await nextCode('E', session, 3);
    const doc: Doc = { ...data, code, createdBy: ctx.user?.id, updatedBy: ctx.user?.id };
    let temporaryPassword: string | undefined;
    if (loginEnabled) {
      const login = await createLogin(doc, input, ctx, session);
      doc.userId = login.userId;
      temporaryPassword = login.temporaryPassword;
    }
    const [emp] = await Employee.create([encryptPii(doc)], { session });
    result = { employee: emp.toObject(), temporaryPassword };
  });
  const emp = result!.employee;
  await invalidateTags('lookups');
  await recordAudit({ user: ctx.user, module: 'employees', action: 'Created employee', entity: emp.code, after: emp, ip: ctx.ip, requestId: ctx.requestId });
  bus.emit('record.created', { module: 'employees', title: 'Employee', record: presentEmployee(emp, false)!, user: ctx.user });
  return { employee: presentEmployee(emp, true), temporaryPassword: result!.temporaryPassword };
}

export async function updateEmployee(code: string, patch: Partial<EmployeeInput>, ctx: Ctx) {
  const before = await getEmployeeDoc(code, ctx);
  await guardSuperAdmin(before, ctx, patch.role);
  const merged = { ...before, ...patch, aadhaar: patch.aadhaar ?? decryptField(before.aadhaar), pan: patch.pan ?? decryptField(before.pan) };
  kycCheck(merged);
  if (patch.aadhaar) await assertUniqueAadhaar(patch.aadhaar, before._id);
  if (patch.email && patch.email !== before.email && (await Employee.exists({ email: patch.email, deletedAt: null, _id: { $ne: before._id } }))) {
    throw ApiError.conflict('An employee with this email already exists');
  }
  const { loginEnabled, loginRole, password, ...data } = patch;
  const emailChanged = Boolean(data.email && data.email.toLowerCase() !== before.email?.toLowerCase());
  if (emailChanged && before.userId && (await User.exists({ email: data.email!.toLowerCase(), code: { $ne: before.userId } }))) {
    throw ApiError.conflict('Another login already uses this email');
  }
  let temporaryPassword: string | undefined;
  let newHash: string | undefined;
  if (password && before.userId) {
    const target = await User.findOne({ code: before.userId }, { role: 1, email: 1 }).lean();
    if (target?.role === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden('Only a Super Admin can reset a Super Admin password');
    const problems = passwordProblems(password, target?.email ?? before.email ?? undefined);
    if (problems.length) throw ApiError.validation(problems.map((message) => ({ path: 'password', message })));
    newHash = await hashPassword(password);
  }
  let after: Doc | null = null;
  await mongoose.connection.transaction(async (session) => {
    const set: Doc = encryptPii({ ...data, updatedBy: ctx.user?.id });
    if (loginEnabled && !before.userId) {
      const login = await createLogin({ ...before, ...data, code }, { ...(patch as EmployeeInput), loginRole }, ctx, session);
      set.userId = login.userId;
      temporaryPassword = login.temporaryPassword;
    }
    after = await Employee.findOneAndUpdate({ _id: before._id }, { $set: set }, { new: true, runValidators: true, session }).lean();
    if (before.userId) {
      const userSet: Doc = { employeeName: after!.name, name: after!.name };
      if (loginEnabled === false) userSet.status = 'Disabled';
      if (loginEnabled === true) userSet.status = 'Active';
      if (['Resigned', 'Terminated', 'Inactive'].includes(after!.status)) userSet.status = 'Disabled';
      if (loginRole) {
        if (loginRole === SUPER_ADMIN && ctx.user?.role !== SUPER_ADMIN) throw ApiError.forbidden();
        userSet.role = loginRole;
      }
      if (data.site) userSet.sites = [data.site];
      if (emailChanged) userSet.email = data.email!.toLowerCase();
      if (newHash) Object.assign(userSet, { passwordHash: newHash, passwordChangedAt: new Date(), mustChangePassword: true, failedLogins: 0, lockUntil: null });
      const security = userSet.status === 'Disabled' || loginRole || newHash || emailChanged;
      await User.updateOne({ code: before.userId }, { $set: userSet, ...(security ? { $inc: { tokenVersion: 1 } } : {}) }, { session });
    }
  });
  if (before.userId) await forgetAuthUser(before.userId);
  if (newHash) await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Reset password', entity: before.userId ?? undefined, ip: ctx.ip, requestId: ctx.requestId });
  if (emailChanged && before.userId) await recordAudit({ user: ctx.user, module: 'users_roles', action: 'Changed login email', entity: before.userId, ip: ctx.ip, requestId: ctx.requestId });
  await invalidateTags('lookups');
  await recordAudit({ user: ctx.user, module: 'employees', action: 'Updated employee', entity: code, before, after: after!, ip: ctx.ip, requestId: ctx.requestId });
  bus.emit('record.updated', { module: 'employees', title: 'Employee', record: presentEmployee(after, false)!, before: presentEmployee(before, false), user: ctx.user });
  return { employee: presentEmployee(after, true), temporaryPassword };
}

export async function deleteEmployee(code: string, ctx: Ctx) {
  const before = await getEmployeeDoc(code, ctx);
  await guardSuperAdmin(before, ctx);
  await Employee.updateOne({ _id: before._id }, { $set: { deletedAt: new Date(), status: 'Inactive', updatedBy: ctx.user?.id } });
  if (before.userId) {
    await User.updateOne({ code: before.userId }, { $set: { status: 'Disabled' }, $inc: { tokenVersion: 1 } });
    await forgetAuthUser(before.userId);
  }
  await invalidateTags('lookups');
  await recordAudit({ user: ctx.user, module: 'employees', action: 'Deleted employee', entity: code, before, ip: ctx.ip, requestId: ctx.requestId });
}

export async function setTracking(code: string, on: boolean, ctx: Ctx) {
  const before = await getEmployeeDoc(code, ctx);
  await guardSuperAdmin(before, ctx);
  await Employee.updateOne({ _id: before._id }, { $set: { locationTracking: on, updatedBy: ctx.user?.id } });
  await recordAudit({ user: ctx.user, module: 'employees', action: on ? 'Enabled location tracking' : 'Disabled location tracking', entity: code, ip: ctx.ip, requestId: ctx.requestId });
  return { id: code, locationTracking: on };
}

/** The Employee linked to the signed-in user (punches, self-service). */
export async function employeeOfUser(ctx: Ctx) {
  const id = ctx.user?.employeeId;
  if (!id) return null;
  return Employee.findOne({ code: id, deletedAt: null }).lean();
}

export function salaryPreview(e: Doc) {
  const gross = Number(e.ctc) || 0;
  const basic = Math.round((gross * (e.basicPct ?? 50)) / 100);
  const hra = Math.round((gross * (e.hraPct ?? 20)) / 100);
  return { gross, basic, hra, special: Math.max(0, gross - basic - hra) };
}
