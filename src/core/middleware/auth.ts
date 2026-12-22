import type { Request, RequestHandler } from 'express';
import { getRedis } from '../../config/redis.js';
import { env } from '../../config/env.js';
import { ApiError } from '../http/ApiError.js';
import { verifyAccessToken } from '../security/tokens.js';
import { User } from '../../modules/users/user.model.js';
import type { AuthUser } from '../../modules/auth/auth.types.js';
import { can } from '../../modules/rbac/rbac.service.js';
import type { Action } from '../../modules/rbac/rbac.generated.js';
import { assignedSites } from '../../modules/projects/siteAliases.js';

const stateKey = (id: string) => `auth:user:${id}`;

/** Auth state is cached briefly so revocation (tokenVersion bump / disable) applies within seconds. */
export async function loadAuthUser(id: string): Promise<AuthUser | null> {
  const redis = getRedis();
  const hit = await redis.get(stateKey(id)).catch(() => null);
  if (hit) return JSON.parse(hit) as AuthUser;
  const u = await User.findOne({ code: id, deletedAt: null }).lean();
  if (!u) return null;
  if (u.deletionDueAt && u.deletionDueAt <= new Date()) {
    const { closeIfDeletionDue } = await import('../../modules/self/accountDeletion.service.js');
    await closeIfDeletionDue(u);
    return null;
  }
  const scope = await assignedSites(u.sites ?? [], u.employeeId);
  const state: AuthUser = {
    id: u.code, email: u.email, name: u.name, role: u.role, employeeId: u.employeeId, employeeName: u.employeeName,
    sites: scope.sites, blocks: scope.blocks, tv: u.tokenVersion, status: u.status,
  };
  await redis.set(stateKey(id), JSON.stringify(state), 'EX', 60).catch(() => undefined);
  return state;
}

export const forgetAuthUser = (id: string) => getRedis().del(stateKey(id)).catch(() => 0);

function bearer(req: Request): string | null {
  const h = req.get('authorization');
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = bearer(req);
  if (!token) return next(ApiError.unauthorized());
  const payload = verifyAccessToken(token);
  if (!payload) return next(new ApiError(401, 'TOKEN_INVALID', 'Session expired, please sign in again'));
  const user = await loadAuthUser(payload.sub);
  if (!user || user.status !== 'Active' || user.tv !== payload.tv) {
    return next(new ApiError(401, 'TOKEN_REVOKED', 'Session expired, please sign in again'));
  }
  req.user = user;
  next();
};

export function authorize(module: string, action: Action): RequestHandler {
  return async (req, _res, next) => {
    if (!(await can(req.user, module, action))) return next(ApiError.forbidden());
    next();
  };
}

/** Rejects cookie-authenticated calls from origins outside the allow-list (defence in depth on top of SameSite). */
export const checkOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.get('origin');
  if (origin && !env.CORS_ORIGINS.includes(origin)) return next(ApiError.forbidden('Origin not allowed'));
  next();
};
