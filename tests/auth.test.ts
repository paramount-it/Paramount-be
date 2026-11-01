import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { api, getApp, loginAs, PASSWORD } from './helpers.js';
import { User } from '../src/modules/users/user.model.js';
import { hashPassword } from '../src/core/security/password.js';

const refreshCookie = (cookies: string[]) => cookies.find((c) => c.startsWith('pc_rt='))!.split(';')[0];

describe('auth', () => {
  it('logs in, returns profile with permissions and sets an httpOnly strict refresh cookie', async () => {
    const { token, cookie } = await loginAs('hr');
    const c = cookie.find((x) => x.startsWith('pc_rt='))!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Strict/i);
    expect(c).toMatch(/Path=\/api\/v1\/auth/);
    const me = await api(token).get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.role).toBe('hr');
    expect(me.body.data.permissions.payroll.view).toBe(true);
  });

  it('rejects bad passwords with a generic message and locks after 5 failures', async () => {
    await User.create({ code: 'U-LOCK', email: 'lock@example.com', name: 'Lock', role: 'employee', passwordHash: await hashPassword(PASSWORD) });
    for (let i = 0; i < 5; i++) {
      const r = await request(getApp()).post('/api/v1/auth/login').send({ email: 'lock@example.com', password: 'wrong-password' });
      expect(r.status).toBe(401);
    }
    const locked = await request(getApp()).post('/api/v1/auth/login').send({ email: 'lock@example.com', password: PASSWORD });
    expect([401, 423]).toContain(locked.status);
    const unknown = await request(getApp()).post('/api/v1/auth/login').send({ email: 'nobody@example.com', password: 'x' });
    expect(unknown.status).toBe(401);
  });

  it('rotates refresh tokens and revokes every session when an old one is replayed', async () => {
    const { cookie, token } = await loginAs('accounts');
    const first = refreshCookie(cookie);
    const origin = 'http://localhost:5173';
    const r1 = await request(getApp()).post('/api/v1/auth/refresh').set('Origin', origin).set('Cookie', first);
    expect(r1.status).toBe(200);
    const second = refreshCookie(r1.headers['set-cookie'] as unknown as string[]);
    expect(second).not.toBe(first);

    const replay = await request(getApp()).post('/api/v1/auth/refresh').set('Origin', origin).set('Cookie', first);
    expect(replay.status).toBe(401);
    const afterReuse = await request(getApp()).post('/api/v1/auth/refresh').set('Origin', origin).set('Cookie', second);
    expect(afterReuse.status).toBe(401);
    expect((await api(token).get('/auth/me')).status).toBe(401);
  });

  it('gives the mobile app its refresh token in the body instead of a cookie', async () => {
    await User.create({ code: 'U-MOB', email: 'mobile@example.com', name: 'Mobile', role: 'accounts', passwordHash: await hashPassword(PASSWORD), mustChangePassword: false });
    const login = await request(getApp()).post('/api/v1/auth/login').set('X-Client', 'mobile').send({ email: 'mobile@example.com', password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.headers['set-cookie']).toBeUndefined();
    const { refreshToken } = login.body.data;
    expect(typeof refreshToken).toBe('string');

    expect((await request(getApp()).post('/api/v1/auth/refresh').send({ refreshToken })).status).toBe(401);
    const r1 = await request(getApp()).post('/api/v1/auth/refresh').set('X-Client', 'mobile').send({ refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.data.refreshToken).not.toBe(refreshToken);
    expect((await api(r1.body.data.accessToken).get('/auth/me')).status).toBe(200);

    const out = await request(getApp()).post('/api/v1/auth/logout').set('X-Client', 'mobile').set('Authorization', `Bearer ${r1.body.data.accessToken}`).send({ refreshToken: r1.body.data.refreshToken });
    expect(out.status).toBe(204);
    expect((await request(getApp()).post('/api/v1/auth/refresh').set('X-Client', 'mobile').send({ refreshToken: r1.body.data.refreshToken })).status).toBe(401);
  });

  it('refuses cookie endpoints from foreign origins', async () => {
    const { cookie } = await loginAs('accounts');
    const r = await request(getApp()).post('/api/v1/auth/refresh').set('Origin', 'https://evil.example').set('Cookie', refreshCookie(cookie));
    expect(r.status).toBe(403);
  });

  it('requires a token for ERP routes', async () => {
    expect((await api().get('/erp/projects')).status).toBe(401);
    expect((await api('not-a-jwt').get('/erp/projects')).status).toBe(401);
  });
});

describe('security middleware', () => {
  it('blocks NoSQL operator injection in body and query', async () => {
    const { token } = await loginAs('super_admin');
    const body = await api(token).post('/erp/projects', { name: { $gt: '' }, client: 'x', site: 'y' });
    expect(body.status).toBe(400);
    const login = await request(getApp()).post('/api/v1/auth/login').send({ email: { $ne: null }, password: { $ne: null } });
    expect(login.status).toBe(400);
    const q = await api(token).get('/erp/projects?status[$ne]=x');
    expect(q.status).toBe(400);
  });

  it('sets security headers and hides Express', async () => {
    const r = await request(getApp()).get('/health');
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-request-id']).toBeTruthy();
  });

  it('returns a structured 404 for unknown routes', async () => {
    const r = await request(getApp()).get('/api/v1/nope');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBeTruthy();
  });
});
