import { randomUUID } from 'node:crypto';
import type { HydratedDocument } from 'mongoose';
import { cloudinary, cloudinaryEnabled } from '../../config/cloudinary.js';
import { logger } from '../../config/logger.js';
import { invalidateTags } from '../../core/cache/cache.js';
import { ApiError } from '../../core/http/ApiError.js';
import { hashPassword, verifyPassword } from '../../core/security/password.js';
import { forgetAuthUser } from '../../core/middleware/auth.js';
import type { Ctx } from '../../core/crud/register.js';
import { AuditLog } from '../audit/audit.model.js';
import { recordAudit } from '../audit/audit.service.js';
import { Employee } from '../hr/employees/employee.model.js';
import { eraseLocationHistory } from '../hr/location/location.day.js';
import { Notification } from '../notifications/notification.model.js';
import { SUPER_ADMIN } from '../rbac/rbac.service.js';
import { Asset } from '../uploads/asset.model.js';
import { User, type UserDoc } from '../users/user.model.js';

export const ACCOUNT_DELETION_GRACE_DAYS = 7;

export type DeletionStatus = {
  pending: boolean;
  graceDays: number;
  requestedAt: string | null;
  deleteAt: string | null;
};

function statusOf(user: { deletionRequestedAt?: Date | null; deletionDueAt?: Date | null }): DeletionStatus {
  const pending = Boolean(user.deletionDueAt);
  return {
    pending,
    graceDays: ACCOUNT_DELETION_GRACE_DAYS,
    requestedAt: user.deletionRequestedAt ? user.deletionRequestedAt.toISOString() : null,
    deleteAt: user.deletionDueAt ? user.deletionDueAt.toISOString() : null,
  };
}

function requireMobileEmployee(ctx: Ctx) {
  if (ctx.user?.role === SUPER_ADMIN) throw ApiError.forbidden('This account cannot be deleted from the app');
  if (!ctx.user?.employeeId) throw ApiError.badRequest('Your login is not linked to an employee record');
}

export async function getDeletionStatus(ctx: Ctx): Promise<DeletionStatus> {
  requireMobileEmployee(ctx);
  const user = await User.findOne({ code: ctx.user!.id, deletedAt: null }).lean();
  if (!user) throw ApiError.unauthorized();
  if (user.deletionDueAt && user.deletionDueAt <= new Date()) {
    await finalizeAccountDeletion(user.code);
    throw new ApiError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
  }
  return statusOf(user);
}

export async function requestAccountDeletion(password: string, ctx: Ctx): Promise<DeletionStatus> {
  requireMobileEmployee(ctx);
  const user = await User.findOne({ code: ctx.user!.id, deletedAt: null }).select('+passwordHash');
  if (!user) throw ApiError.unauthorized();
  if (!(await verifyPassword(user.passwordHash, password))) {
    throw new ApiError(400, 'WRONG_PASSWORD', 'Current password is incorrect.');
  }
  await schedule(user, ctx, 'Requested account deletion');
  return statusOf(user);
}

async function schedule(user: HydratedDocument<UserDoc>, ctx: Ctx, action: string) {
  if (user.deletionDueAt && user.deletionDueAt > new Date()) return;
  const requestedAt = new Date();
  user.deletionRequestedAt = requestedAt;
  user.deletionDueAt = new Date(requestedAt.getTime() + ACCOUNT_DELETION_GRACE_DAYS * 86_400_000);
  await user.save();
  await recordAudit({
    user: ctx.user, module: 'users_roles', action, entity: user.code,
    detail: `Deletes on ${user.deletionDueAt.toISOString()}`, ip: ctx.ip, requestId: ctx.requestId,
  });
}

async function unschedule(user: HydratedDocument<UserDoc>, ctx: Ctx, action: string) {
  user.deletionRequestedAt = null;
  user.deletionDueAt = null;
  await user.save();
  await recordAudit({ user: ctx.user, module: 'users_roles', action, entity: user.code, ip: ctx.ip, requestId: ctx.requestId });
}

async function loginsOfEmployee(employeeId: string) {
  const users = await User.find({ employeeId, deletedAt: null });
  if (!users.length) throw ApiError.badRequest('This employee has no app account to delete');
  if (users.some((u) => u.role === SUPER_ADMIN)) throw ApiError.forbidden('A Super Admin account cannot be deleted this way');
  return users;
}

/** HR handling an email request: same waiting period as the app. The caller must have checked access to the employee. */
export async function requestEmployeeAccountDeletion(employeeId: string, ctx: Ctx) {
  const users = await loginsOfEmployee(employeeId);
  for (const user of users) await schedule(user, ctx, 'Scheduled account deletion');
  return statusOf(users[0]);
}

export async function cancelEmployeeAccountDeletion(employeeId: string, ctx: Ctx) {
  const users = await loginsOfEmployee(employeeId);
  for (const user of users) {
    if (!user.deletionDueAt) continue;
    if (user.deletionDueAt <= new Date()) throw ApiError.conflict('The waiting period is over, so this account can no longer be restored');
    await unschedule(user, ctx, 'Cancelled account deletion');
  }
  return statusOf(users[0]);
}

export async function cancelAccountDeletion(ctx: Ctx): Promise<DeletionStatus> {
  requireMobileEmployee(ctx);
  const user = await User.findOne({ code: ctx.user!.id, deletedAt: null });
  if (!user) throw ApiError.unauthorized();
  if (user.deletionDueAt && user.deletionDueAt <= new Date()) {
    await finalizeAccountDeletion(user.code);
    throw new ApiError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
  }
  if (user.deletionDueAt) await unschedule(user, ctx, 'Cancelled account deletion');
  return statusOf(user);
}

/** Employee details not needed for payroll or statutory records. The website's delete-account page lists these. */
const ERASED_EMPLOYEE_FIELDS = [
  'email', 'phone', 'personalEmail', 'photo', 'emergencyName', 'emergencyRelation', 'emergencyPhone', 'bloodGroup', 'maritalStatus',
];
const unset = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, 1 as const]));

/** Replaced photos are only recorded in the audit trail, so those are removed along with the current one. */
async function erasePhotos(employeeId: string) {
  const [emp, history] = await Promise.all([
    Employee.findOne({ code: employeeId }, { photo: 1 }).lean(),
    AuditLog.find({ entity: employeeId, 'changes.photo': { $exists: true } }, { changes: 1 }).lean(),
  ]);
  const codes = [emp?.photo, ...history.flatMap((h: any) => [h.changes.photo.from, h.changes.photo.to])]
    .filter((c): c is string => typeof c === 'string' && c.length > 0);
  for (const asset of await Asset.find({ code: { $in: codes } })) {
    if (cloudinaryEnabled) {
      await cloudinary.uploader.destroy(asset.publicId, { resource_type: asset.resourceType, type: asset.deliveryType, invalidate: true });
    }
    await asset.deleteOne();
  }
}

/** Permanently removes personal data of a deleted app account. Safe to run again if an earlier run stopped part-way. */
export async function eraseAccountData(userCode: string) {
  const user = await User.findOne({ code: userCode, deletedAt: { $ne: null }, deletionDueAt: { $lte: new Date() }, dataErasedAt: null });
  if (!user) return false;
  const { employeeId } = user;

  if (employeeId) {
    await erasePhotos(employeeId);
    await Employee.updateOne({ code: employeeId }, { $unset: unset(ERASED_EMPLOYEE_FIELDS) });
    await eraseLocationHistory(employeeId);
  }
  const entities = employeeId ? [user.code, employeeId] : [user.code];
  await AuditLog.updateMany({ entity: { $in: entities } }, { $unset: unset(ERASED_EMPLOYEE_FIELDS.map((f) => `changes.${f}`)) });
  await AuditLog.updateMany({ entity: user.code, detail: /@/ }, { $unset: { detail: 1 } });
  // Only notices addressed to this user alone: an empty audience would show them to everyone.
  await Notification.deleteMany({ audienceUsers: { $size: 1, $all: [user.code] }, audienceRoles: { $size: 0 } });

  await User.updateOne(
    { _id: user._id },
    {
      $set: { email: `deleted+${user.code}@deleted.invalid`, passwordHash: await hashPassword(randomUUID()), dataErasedAt: new Date() },
      $unset: { lastLoginAt: 1, lastLoginIp: 1 },
    },
  );
  return true;
}

/** A failed erasure must not break sign-in or stop other accounts; the hourly job tries again. */
async function tryErase(userCode: string) {
  try {
    return await eraseAccountData(userCode);
  } catch (err) {
    logger.error({ err, user: userCode }, 'Account data erasure failed');
    return false;
  }
}

/**
 * Closes the login and erases personal data. Deleting an app account is not leaving the company:
 * the employee stays in HR and payroll with their attendance and statutory records.
 */
export async function finalizeAccountDeletion(userCode: string) {
  const user = await User.findOne({ code: userCode, deletedAt: null });
  if (!user) return false;
  if (!user.deletionDueAt || user.deletionDueAt > new Date()) return false;

  const employeeId = user.employeeId;
  user.deletedAt = new Date();
  user.status = 'Disabled';
  user.tokenVersion += 1;
  user.deletionRequestedAt = user.deletionRequestedAt ?? new Date();
  await user.save();
  await forgetAuthUser(user.code);

  if (employeeId) {
    await Employee.updateOne(
      { code: employeeId },
      { $set: { locationTracking: false, appAccountDeletedAt: new Date(), updatedBy: user.code }, $unset: { userId: 1 } },
    );
    await invalidateTags('lookups');
  }

  await recordAudit({
    module: 'users_roles', action: 'Deleted app account', entity: user.code,
    detail: employeeId ? `Employee ${employeeId} stays in HR records` : undefined,
  });
  await tryErase(user.code);
  return true;
}

export async function finalizeDueAccountDeletions() {
  const due = await User.find({ deletedAt: null, deletionDueAt: { $lte: new Date() } }, { code: 1 }).lean();
  let deleted = 0;
  for (const user of due) {
    if (await finalizeAccountDeletion(user.code)) deleted += 1;
  }
  // Retries failed erasures and covers accounts deleted before erasure existed.
  const unerased = await User.find({ deletedAt: { $ne: null }, deletionDueAt: { $lte: new Date() }, dataErasedAt: null }, { code: 1 }).lean();
  let erased = 0;
  for (const user of unerased) {
    if (await tryErase(user.code)) erased += 1;
  }
  return { deleted, erased };
}

/** Used by login and session checks. Returns true when the account was closed. */
export async function closeIfDeletionDue(user: { code: string; deletionDueAt?: Date | null }) {
  if (!user.deletionDueAt || user.deletionDueAt > new Date()) return false;
  await finalizeAccountDeletion(user.code);
  return true;
}
