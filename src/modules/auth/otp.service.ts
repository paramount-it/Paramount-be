import { randomInt, timingSafeEqual } from 'node:crypto';
import { getRedis } from '../../config/redis.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../../core/http/ApiError.js';
import { mailer } from '../../core/mail/mailer.js';
import { newId, sha256 } from '../../core/security/tokens.js';
import { User, type UserDoc } from '../users/user.model.js';
import { recordAudit } from '../audit/audit.service.js';

const CODE_TTL_SEC = 10 * 60;
const RESEND_AFTER_SEC = 60;
const MAX_RESENDS = 3;
const MAX_ATTEMPTS = 5;

const key = (challenge: string) => `otp:${sha256(challenge)}`;

interface Pending {
  uid: string;
  tv: number;
  hash: string;
  attempts: number;
  resends: number;
  sentAt: number;
}

/** Roles that must enter an emailed code after their password. */
export const otpRequired = (role: string) => env.LOGIN_OTP_ROLES.includes('*') || env.LOGIN_OTP_ROLES.includes(role);

/** Development only: lets the sign-in screen show the code when email isn't set up yet. */
const devCode = (code: string) => (env.showOtpCode ? { devCode: code } : {});

export const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  const shown = name.length <= 2 ? name[0] : `${name[0]}${'*'.repeat(Math.min(name.length - 2, 6))}${name[name.length - 1]}`;
  return `${shown}@${domain}`;
};

const hashCode = (challenge: string, code: string) => sha256(`${challenge}:${code}`);

async function sendCode(user: Pick<UserDoc, 'email' | 'name'>, code: string, ip: string) {
  try {
    await mailCode(user, code, ip);
  } catch (err) {
    if (!env.showOtpCode) throw err;
    logger.warn({ err, to: user.email }, 'Sign-in code email failed — continuing because the code is shown on screen (development)');
  }
}

async function mailCode(user: Pick<UserDoc, 'email' | 'name'>, code: string, ip: string) {
  const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const mins = CODE_TTL_SEC / 60;
  await mailer.send({
    to: user.email,
    subject: `${code} is your Paramount ERP sign-in code`,
    text: `Hello ${user.name},\n\nYour Paramount ERP sign-in code is ${code}. It expires in ${mins} minutes.\n\nRequested ${when} from IP ${ip || 'unknown'}.\nIf this wasn't you, change your password and inform your administrator.\n`,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;max-width:420px">
  <p>Hello ${escapeHtml(user.name)},</p>
  <p>Your Paramount ERP sign-in code is:</p>
  <p style="font-size:28px;font-weight:bold;letter-spacing:6px;margin:16px 0">${code}</p>
  <p>It expires in ${mins} minutes. Never share this code with anyone.</p>
  <p style="color:#6b7280;font-size:12px">Requested ${escapeHtml(when)} from IP ${escapeHtml(ip || 'unknown')}. If this wasn't you, change your password and inform your administrator.</p>
</div>`,
  });
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
const expired = () => new ApiError(401, 'OTP_EXPIRED', 'This code has expired. Enter your email and password again.');

async function save(challenge: string, rec: Pending) {
  const redis = getRedis();
  const ttl = await redis.ttl(key(challenge));
  await redis.set(key(challenge), JSON.stringify(rec), 'EX', ttl > 0 ? ttl : CODE_TTL_SEC);
}

async function load(challenge: string) {
  const raw = await getRedis().get(key(challenge));
  if (!raw) throw expired();
  return JSON.parse(raw) as Pending;
}

/** Emails a fresh code and returns the challenge the browser sends back with it. */
export async function startOtp(user: UserDoc, ip: string) {
  const challenge = newId(24);
  const code = newCode();
  await sendCode(user, code, ip);
  const rec: Pending = { uid: user.code, tv: user.tokenVersion, hash: hashCode(challenge, code), attempts: 0, resends: 0, sentAt: Date.now() };
  await getRedis().set(key(challenge), JSON.stringify(rec), 'EX', CODE_TTL_SEC);
  return { challenge, email: maskEmail(user.email), expiresIn: CODE_TTL_SEC, resendIn: RESEND_AFTER_SEC, ...devCode(code) };
}

export async function resendOtp(challenge: string, ip: string) {
  const rec = await load(challenge);
  const wait = Math.ceil((rec.sentAt + RESEND_AFTER_SEC * 1000 - Date.now()) / 1000);
  if (wait > 0) throw new ApiError(429, 'OTP_RESEND_WAIT', `Please wait ${wait} seconds before asking for a new code.`);
  if (rec.resends >= MAX_RESENDS) throw new ApiError(429, 'OTP_RESEND_LIMIT', 'Too many codes requested. Enter your email and password again.');
  const user = await User.findOne({ code: rec.uid, deletedAt: null }).lean();
  if (!user || user.status !== 'Active') throw expired();
  const code = newCode();
  await sendCode(user, code, ip);
  Object.assign(rec, { hash: hashCode(challenge, code), attempts: 0, resends: rec.resends + 1, sentAt: Date.now() });
  await save(challenge, rec);
  return { resendIn: RESEND_AFTER_SEC, ...devCode(code) };
}

/** Checks the emailed code; on success returns the user so a session can be started. */
export async function verifyOtp(challenge: string, code: string, ip: string) {
  const rec = await load(challenge);
  const given = Buffer.from(hashCode(challenge, code.replace(/\s/g, '')));
  if (!timingSafeEqual(given, Buffer.from(rec.hash))) {
    rec.attempts += 1;
    if (rec.attempts >= MAX_ATTEMPTS) {
      await getRedis().del(key(challenge));
      await recordAudit({ module: 'users_roles', action: 'Sign-in code failed too many times', entity: rec.uid, ip });
      throw new ApiError(401, 'OTP_TOO_MANY', 'Too many wrong codes. Enter your email and password again.');
    }
    await save(challenge, rec);
    throw new ApiError(400, 'OTP_INVALID', `That code is not right. ${MAX_ATTEMPTS - rec.attempts} attempt${MAX_ATTEMPTS - rec.attempts === 1 ? '' : 's'} left.`);
  }
  await getRedis().del(key(challenge));
  const user = await User.findOne({ code: rec.uid, deletedAt: null });
  if (!user || user.status !== 'Active' || user.tokenVersion !== rec.tv) throw expired();
  return user;
}
