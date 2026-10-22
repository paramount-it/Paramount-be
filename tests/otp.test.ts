import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { PASSWORD, getApp } from './helpers.js';
import { env } from '../src/config/env.js';
import { mailer, type MailMessage } from '../src/core/mail/mailer.js';
import { hashPassword } from '../src/core/security/password.js';
import { User } from '../src/modules/users/user.model.js';

let seq = 0;
async function makeUser(role: string) {
  seq += 1;
  const email = `otp.${role}.${seq}@example.com`;
  await User.create({ code: `U-O${seq}`, email, name: `OTP ${role}`, role, passwordHash: await hashPassword(PASSWORD), mustChangePassword: false });
  return email;
}
const post = (url: string, body: object) => request(getApp()).post(`/api/v1${url}`).send(body);
const login = (email: string) => post('/auth/login', { email, password: PASSWORD });

const sent: MailMessage[] = [];
const realSend = mailer.send;
const lastCode = () => sent.at(-1)!.subject.match(/^(\d{6})/)![1];

beforeEach(() => {
  sent.length = 0;
  mailer.send = async (m) => { sent.push(m); };
  env.LOGIN_OTP_ROLES = ['super_admin', 'hr', 'accounts'];
});
afterEach(() => {
  mailer.send = realSend;
  env.LOGIN_OTP_ROLES = [];
});

describe('email code after password', () => {
  it('emails a code to required roles and signs in only with the right code', async () => {
    const email = await makeUser('accounts');
    const res = await login(email);
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeUndefined();
    expect(res.body.data.otp.email).toMatch(/^o\*+\d@example\.com$/);
    expect(res.body.data.otp.expiresIn).toBe(600);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    const code = lastCode();
    expect(sent[0].text).toContain(code);

    const { challenge } = res.body.data.otp;
    const wrong = code === '000000' ? '111111' : '000000';
    const bad = await post('/auth/otp/verify', { challenge, code: wrong });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('OTP_INVALID');

    const good = await post('/auth/otp/verify', { challenge, code });
    expect(good.status).toBe(200);
    expect(good.body.data.accessToken).toBeTruthy();
    expect((await post('/auth/otp/verify', { challenge, code })).body.error.code).toBe('OTP_EXPIRED');
  });

  it('cancels the attempt after five wrong codes and limits resends', async () => {
    const email = await makeUser('hr');
    const { challenge } = (await login(email)).body.data.otp;
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    expect((await post('/auth/otp/resend', { challenge })).body.error.code).toBe('OTP_RESEND_WAIT');
    for (let i = 0; i < 4; i += 1) expect((await post('/auth/otp/verify', { challenge, code: wrong })).status).toBe(400);
    const last = await post('/auth/otp/verify', { challenge, code: wrong });
    expect(last.status).toBe(401);
    expect(last.body.error.code).toBe('OTP_TOO_MANY');
  });

  it('applies to every role with *, and returns the code only when showing it is enabled', async () => {
    env.LOGIN_OTP_ROLES = ['*'];
    const email = await makeUser('site_supervisor');
    const hidden = await login(email);
    expect(hidden.body.data.otp.challenge).toBeTruthy();
    expect(hidden.body.data.otp.devCode).toBeUndefined();
    env.showOtpCode = true;
    try {
      const shown = await login(email);
      expect(shown.body.data.otp.devCode).toBe(lastCode());
    } finally {
      env.showOtpCode = false;
    }
  });

  it('signs other roles straight in with just the password', async () => {
    const email = await makeUser('site_manager');
    const res = await login(email);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(sent).toHaveLength(0);
  });
});
