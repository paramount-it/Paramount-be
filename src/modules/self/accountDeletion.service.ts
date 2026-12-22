import { ApiError } from '../../core/http/ApiError.js';
import { verifyPassword } from '../../core/security/password.js';
import { forgetAuthUser } from '../../core/middleware/auth.js';
import type { Ctx } from '../../core/crud/register.js';
import { recordAudit } from '../audit/audit.service.js';
import { Employee } from '../hr/employees/employee.model.js';
import { SUPER_ADMIN } from '../rbac/rbac.service.js';
import { User } from '../users/user.model.js';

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
  if (user.deletionDueAt && user.deletionDueAt > new Date()) return statusOf(user);

  const requestedAt = new Date();
  user.deletionRequestedAt = requestedAt;
  user.deletionDueAt = new Date(requestedAt.getTime() + ACCOUNT_DELETION_GRACE_DAYS * 86_400_000);
  await user.save();
  await recordAudit({
    user: ctx.user, module: 'users_roles', action: 'Requested account deletion', entity: user.code,
    detail: `Deletes on ${user.deletionDueAt.toISOString()}`, ip: ctx.ip, requestId: ctx.requestId,
  });
  return statusOf(user);
}

export async function cancelAccountDeletion(ctx: Ctx): Promise<DeletionStatus> {
  requireMobileEmployee(ctx);
  const user = await User.findOne({ code: ctx.user!.id, deletedAt: null });
  if (!user) throw ApiError.unauthorized();
  if (user.deletionDueAt && user.deletionDueAt <= new Date()) {
    await finalizeAccountDeletion(user.code);
    throw new ApiError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
  }
  if (!user.deletionDueAt) return statusOf(user);

  user.deletionRequestedAt = null;
  user.deletionDueAt = null;
  await user.save();
  await recordAudit({
    user: ctx.user, module: 'users_roles', action: 'Cancelled account deletion', entity: user.code,
    ip: ctx.ip, requestId: ctx.requestId,
  });
  return statusOf(user);
}

/** Soft-deletes the login and linked employee. Attendance, payroll and statutory records stay for company obligations. */
export async function finalizeAccountDeletion(userCode: string) {
  const user = await User.findOne({ code: userCode, deletedAt: null });
  if (!user) return false;
  if (!user.deletionDueAt || user.deletionDueAt > new Date()) return false;

  const employeeId = user.employeeId;
  user.deletedAt = new Date();
  user.status = 'Disabled';
  user.email = `deleted+${user.code}+${user.email}`;
  user.tokenVersion += 1;
  user.deletionRequestedAt = user.deletionRequestedAt ?? new Date();
  await user.save();
  await forgetAuthUser(user.code);

  if (employeeId) {
    await Employee.updateOne(
      { code: employeeId, deletedAt: null },
      { $set: { deletedAt: new Date(), status: 'Inactive', locationTracking: false, updatedBy: user.code } },
    );
  }

  await recordAudit({
    module: 'users_roles', action: 'Deleted app account', entity: user.code,
    detail: employeeId ? `Employee ${employeeId} marked inactive` : undefined,
  });
  return true;
}

export async function finalizeDueAccountDeletions() {
  const due = await User.find({ deletedAt: null, deletionDueAt: { $lte: new Date() } }, { code: 1 }).lean();
  let deleted = 0;
  for (const user of due) {
    if (await finalizeAccountDeletion(user.code)) deleted += 1;
  }
  return { deleted };
}

/** Used by login and session checks. Returns true when the account was closed. */
export async function closeIfDeletionDue(user: { code: string; deletionDueAt?: Date | null }) {
  if (!user.deletionDueAt || user.deletionDueAt > new Date()) return false;
  await finalizeAccountDeletion(user.code);
  return true;
}
