import type { HydratedDocument } from 'mongoose';
import { getRedis } from '../../config/redis.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../core/http/ApiError.js';
import { dummyVerify, hashPassword, passwordProblems, verifyPassword } from '../../core/security/password.js';
import { newId, newRefreshToken, sha256, signAccessToken } from '../../core/security/tokens.js';
import { forgetAuthUser } from '../../core/middleware/auth.js';
import { User, type UserDoc } from '../users/user.model.js';
import { getPermissions, SUPER_ADMIN } from '../rbac/rbac.service.js';
import { recordAudit } from '../audit/audit.service.js';
import type { AuthUser } from './auth.types.js';
import { otpRequired, startOtp } from './otp.service.js';
import { closeIfDeletionDue } from '../self/accountDeletion.service.js';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const refreshTtlSec = () => env.REFRESH_TOKEN_TTL_DAYS * 86400;
const rtKey = (hash: string) => `rt:${hash}`;
const usedKey = (hash: string) => `rtused:${hash}`;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

interface RefreshRecord {
  uid: string;
  tv: number;
  fam: string;
}

async function issueTokens(user: Pick<UserDoc, 'code' | 'role' | 'tokenVersion'>, family = newId()): Promise<TokenPair> {
  const refreshToken = newRefreshToken();
  const rec: RefreshRecord = { uid: user.code, tv: user.tokenVersion, fam: family };
  await getRedis().set(rtKey(sha256(refreshToken)), JSON.stringify(rec), 'EX', refreshTtlSec());
  return { accessToken: signAccessToken({ sub: user.code, role: user.role, tv: user.tokenVersion }), refreshToken, expiresIn: env.ACCESS_TOKEN_TTL };
}

export async function profileOf(u: AuthUser | UserDoc) {
  const id = 'code' in u ? u.code : u.id;
  const permissions = await getPermissions(u.role);
  return {
    id, name: u.name, email: u.email, role: u.role, employeeId: u.employeeId, employeeName: u.employeeName,
    sites: u.sites ?? [], usesPunch: u.role !== SUPER_ADMIN, permissions,
  };
}

export type LoginResult =
  | { tokens: TokenPair; user: Awaited<ReturnType<typeof profileOf>> & { mustChangePassword: boolean } }
  | { otp: Awaited<ReturnType<typeof startOtp>> };

/** Password step. Roles that need an emailed code get a challenge instead of a session. */
export async function login(email: string, password: string, ip: string): Promise<LoginResult> {
  const user = await User.findOne({ email: email.toLowerCase().trim(), deletedAt: null }).select('+passwordHash');
  const invalid = new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  if (!user) {
    await dummyVerify(password);
    throw invalid;
  }
  if (user.lockUntil && user.lockUntil > new Date()) {
    const mins = Math.ceil((user.lockUntil.getTime() - Date.now()) / 60000);
    throw new ApiError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  if (!(await verifyPassword(user.passwordHash, password))) {
    user.failedLogins += 1;
    if (user.failedLogins >= MAX_FAILED) {
      user.lockUntil = new Date(Date.now() + LOCK_MINUTES * 60000);
      user.failedLogins = 0;
      await recordAudit({ module: 'users_roles', action: 'Account locked', entity: user.code, detail: `${MAX_FAILED} failed logins`, ip });
    }
    await user.save();
    throw invalid;
  }
  if (await closeIfDeletionDue(user)) throw new ApiError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
  if (user.status !== 'Active') throw new ApiError(403, 'ACCOUNT_DISABLED', 'This account is disabled. Contact your administrator.');
  user.failedLogins = 0;
  user.lockUntil = null;
  if (otpRequired(user.role)) {
    await user.save();
    return { otp: await startOtp(user, ip) };
  }
  return completeLogin(user, ip);
}

export async function completeLogin(user: HydratedDocument<UserDoc>, ip: string) {
  user.lastLoginAt = new Date();
  user.lastLoginIp = ip;
  await user.save();
  const tokens = await issueTokens(user);
  return { tokens, user: { ...(await profileOf(user)), mustChangePassword: user.mustChangePassword } };
}

/** Rotates the refresh token. Presenting an already-rotated token revokes every session of that user. */
export async function refresh(token: string) {
  const redis = getRedis();
  const hash = sha256(token);
  const raw = await redis.get(rtKey(hash));
  if (!raw) {
    const reusedBy = await redis.get(usedKey(hash));
    if (reusedBy) {
      await revokeAllSessions(reusedBy);
      await recordAudit({ module: 'users_roles', action: 'Refresh token reuse detected — sessions revoked', entity: reusedBy });
    }
    throw new ApiError(401, 'REFRESH_INVALID', 'Session expired, please sign in again');
  }
  await redis.multi().del(rtKey(hash)).set(usedKey(hash), JSON.parse(raw).uid, 'EX', refreshTtlSec()).exec();
  const rec = JSON.parse(raw) as RefreshRecord;
  const user = await User.findOne({ code: rec.uid, deletedAt: null });
  if (user && await closeIfDeletionDue(user)) throw new ApiError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
  if (!user || user.status !== 'Active' || user.tokenVersion !== rec.tv) throw new ApiError(401, 'REFRESH_INVALID', 'Session expired, please sign in again');
  const tokens = await issueTokens(user, rec.fam);
  return { tokens, user: { ...(await profileOf(user)), mustChangePassword: user.mustChangePassword } };
}

export async function revokeAllSessions(userCode: string) {
  await User.updateOne({ code: userCode }, { $inc: { tokenVersion: 1 } });
  await forgetAuthUser(userCode);
}

export async function logout(token: string | undefined, user?: AuthUser) {
  if (token) await getRedis().del(rtKey(sha256(token)));
  if (user) await revokeAllSessions(user.id);
}

export async function changePassword(auth: AuthUser, current: string, next: string) {
  const user = await User.findOne({ code: auth.id, deletedAt: null }).select('+passwordHash');
  if (!user) throw ApiError.unauthorized();
  if (!(await verifyPassword(user.passwordHash, current))) throw new ApiError(400, 'WRONG_PASSWORD', 'Current password is incorrect.');
  if (current === next) throw ApiError.validation([{ path: 'newPassword', message: 'New password must be different' }]);
  const problems = passwordProblems(next, user.email);
  if (problems.length) throw ApiError.validation(problems.map((message) => ({ path: 'newPassword', message })));
  user.passwordHash = await hashPassword(next);
  user.passwordChangedAt = new Date();
  user.mustChangePassword = false;
  user.tokenVersion += 1;
  await user.save();
  await forgetAuthUser(user.code);
  return issueTokens(user);
}
