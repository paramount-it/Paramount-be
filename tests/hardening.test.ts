import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { PASSWORD, api, getApp, loginAs, makeEmployee } from './helpers.js';

describe('ERP client contract', () => {
  it('exposes the register catalogue keyed by ERP module, and filters lists by the register date', async () => {
    const { token } = await loginAs('safety');
    const cat = await api(token).get('/erp/registers');
    expect(cat.status).toBe(200);
    const permits = cat.body.data.find((r: { module: string }) => r.module === 'safety_permits');
    expect(permits).toMatchObject({ path: '/safety/permits', dateKey: 'date' });

    const body = { type: 'Hot Work', site: 'Max Hospital — Main Site', activity: 'Cutting' };
    await api(token).post(`/erp${permits.path}`, { ...body, date: '2026-09-30' });
    const inOct = await api(token).post(`/erp${permits.path}`, { ...body, date: '2026-10-15' });
    const list = await api(token).get(`/erp${permits.path}?from=2026-10-01&to=2026-10-31&limit=200`);
    const ids = list.body.data.map((r: { id: string }) => r.id);
    expect(ids).toContain(inOct.body.data.id);
    expect(list.body.data.every((r: { date: string }) => r.date >= '2026-10-01' && r.date <= '2026-10-31')).toBe(true);
  });

  it("serves the signed-in employee's punch for today", async () => {
    const emp = await makeEmployee();
    const { token } = await loginAs('employee', { employee: { code: emp.code, name: emp.name } });
    const today = await api(token).get('/erp/me/punch/today');
    expect(today.status).toBe(200);
    expect(today.body.data).toMatchObject({ punch: null, shiftIn: '09:00' });
  });
});

describe('hardening', () => {
  it('only reflects allow-listed origins in CORS', async () => {
    const good = await request(getApp()).get('/health').set('Origin', 'http://localhost:5173');
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(good.headers['access-control-allow-credentials']).toBe('true');
    const bad = await request(getApp()).get('/health').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('revokes existing access tokens when the password changes', async () => {
    const { token } = await loginAs('accounts');
    const changed = await api(token).post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'N3w!Passw0rd-xyz' });
    expect(changed.status).toBe(200);
    expect((await api(token).get('/auth/me')).status).toBe(401);
    expect((await api(changed.body.data.accessToken).get('/auth/me')).status).toBe(200);
  });

  it('rejects oversized JSON bodies', async () => {
    const { token } = await loginAs('safety');
    const huge = { date: '2026-10-01', type: 'Hot Work', site: 'X', activity: 'x'.repeat(1_200_000) };
    expect((await api(token).post('/erp/safety/permits', huge)).status).toBe(413);
  });

  it('never leaks stack traces or internals on errors', async () => {
    const res = await request(getApp()).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
    expect(res.body.error.stack).toBeUndefined();
  });
});
