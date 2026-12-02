import { Router, type CookieOptions, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { authenticate, checkOrigin } from '../../core/middleware/auth.js';
import { rateLimit } from '../../core/middleware/rateLimit.js';
import { validate } from '../../core/middleware/validate.js';
import { ok, noContent } from '../../core/http/respond.js';
import { ApiError } from '../../core/http/ApiError.js';
import { recordAudit } from '../audit/audit.service.js';
import * as auth from './auth.service.js';
import * as otp from './otp.service.js';

export const REFRESH_COOKIE = 'pc_rt';
const cookieOpts = (): CookieOptions => ({
  httpOnly: true,
  // Cross-site ERP (Vercel) → API (Render) needs Secure + SameSite=None or the refresh cookie is never sent (401).
  secure: env.cookieSecure || env.isProd,
  sameSite: env.cookieSecure || env.isProd ? 'none' : 'lax',
  path: '/api/v1/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86400 * 1000,
});

/** Native apps can't hold the httpOnly cookie, so they send `X-Client: mobile` and keep the refresh token in secure storage. */
const isMobile = (req: Request) => req.get('x-client') === 'mobile';

function sendSession(req: Request, res: Response, tokens: auth.TokenPair, user: unknown) {
  res.setHeader('Cache-Control', 'no-store');
  if (isMobile(req)) return ok(res, { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresIn: tokens.expiresIn, user });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, cookieOpts());
  return ok(res, { accessToken: tokens.accessToken, expiresIn: tokens.expiresIn, user });
}

/** Mobile clients send the refresh token in the body; browsers only ever via the cookie. */
function refreshTokenOf(req: Request): string | undefined {
  const token = isMobile(req) ? req.body?.refreshToken : req.cookies?.[REFRESH_COOKIE];
  return typeof token === 'string' && token.length <= 200 ? token : undefined;
}

export const authRouter = Router();

const loginBody = z.object({ email: z.string().trim().toLowerCase().email().max(200), password: z.string().min(1).max(200) });
const challenge = z.string().min(10).max(100);

authRouter.post(
  '/login',
  rateLimit({ name: 'login-ip', windowSec: 900, max: 50 }),
  rateLimit({ name: 'login-account', windowSec: 900, max: 10, key: (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase().slice(0, 200)}` }),
  validate({ body: loginBody }),
  async (req, res) => {
    const result = await auth.login(req.body.email, req.body.password, req.ip ?? '');
    if ('otp' in result) {
      res.setHeader('Cache-Control', 'no-store');
      return ok(res, { otp: result.otp });
    }
    const { tokens, user } = result;
    await recordAudit({ user: { ...(user as any), tv: 0, status: 'Active' }, module: 'users_roles', action: 'Signed in', entity: user.id, ip: req.ip, requestId: String(req.id) });
    sendSession(req, res, tokens, user);
  },
);

/** Second step of sign-in: the 6-digit code emailed after the password. */
authRouter.post(
  '/otp/verify',
  rateLimit({ name: 'otp-verify', windowSec: 900, max: 30 }),
  validate({ body: z.object({ challenge, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') }) }),
  async (req, res) => {
    const doc = await otp.verifyOtp(req.body.challenge, req.body.code, req.ip ?? '');
    const { tokens, user } = await auth.completeLogin(doc, req.ip ?? '');
    await recordAudit({
      user: { ...(user as any), tv: 0, status: 'Active' }, module: 'users_roles', action: 'Signed in',
      detail: 'Email code verified', entity: user.id, ip: req.ip, requestId: String(req.id),
    });
    sendSession(req, res, tokens, user);
  },
);

authRouter.post(
  '/otp/resend',
  rateLimit({ name: 'otp-resend', windowSec: 900, max: 10 }),
  validate({ body: z.object({ challenge }) }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    ok(res, await otp.resendOtp(req.body.challenge, req.ip ?? ''));
  },
);

authRouter.post('/refresh', checkOrigin, rateLimit({ name: 'refresh', windowSec: 900, max: 120 }), async (req, res) => {
  const token = refreshTokenOf(req);
  if (!token) throw new ApiError(401, 'REFRESH_INVALID', 'Session expired, please sign in again');
  try {
    const { tokens, user } = await auth.refresh(token);
    sendSession(req, res, tokens, user);
  } catch (err) {
    if (!isMobile(req)) res.clearCookie(REFRESH_COOKIE, { ...cookieOpts(), maxAge: undefined });
    throw err;
  }
});

authRouter.post('/logout', checkOrigin, async (req, res) => {
  const token = refreshTokenOf(req);
  let user;
  const header = req.get('authorization');
  if (header) {
    await new Promise<void>((resolve) => authenticate(req, res, () => resolve()));
    user = req.user;
  }
  await auth.logout(token, user);
  if (user) await recordAudit({ user, module: 'users_roles', action: 'Signed out', entity: user.id, ip: req.ip, requestId: String(req.id) });
  res.clearCookie(REFRESH_COOKIE, { ...cookieOpts(), maxAge: undefined });
  noContent(res);
});

authRouter.get('/me', authenticate, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  ok(res, await auth.profileOf(req.user!));
});

authRouter.post(
  '/change-password',
  authenticate,
  rateLimit({ name: 'change-password', windowSec: 900, max: 10, key: (req) => req.user!.id }),
  validate({ body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }) }),
  async (req, res) => {
    const tokens = await auth.changePassword(req.user!, req.body.currentPassword, req.body.newPassword);
    await recordAudit({ user: req.user, module: 'users_roles', action: 'Changed password', entity: req.user!.id, ip: req.ip, requestId: String(req.id) });
    sendSession(req, res, tokens, await auth.profileOf(req.user!));
  },
);
