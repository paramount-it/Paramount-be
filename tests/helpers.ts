import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/core/security/password.js';
import { encryptField } from '../src/core/security/fieldCrypto.js';
import { User } from '../src/modules/users/user.model.js';
import { Employee } from '../src/modules/hr/employees/employee.model.js';

export const PASSWORD = 'Str0ng!Passw0rd';
let app: Express | undefined;
export const getApp = () => (app ??= createApp());
let seq = 0;

export async function makeEmployee(over: Record<string, unknown> = {}) {
  seq += 1;
  const code = `E-${900 + seq}`;
  return Employee.create({
    code, name: `Test Person ${seq}`, role: 'Site Engineer', dept: 'Operations', site: 'Lemon Tree Hotel Interiors', joining: '2024-01-01',
    phone: '+91 98100 00000', email: `person${seq}@example.com`, shiftIn: '09:00', shiftOut: '18:00', ctc: 50000,
    accountNo: encryptField('123456789012'), ...over,
  });
}

/** Creates a user (optionally linked to an employee) and returns an access token for it. */
export async function loginAs(role: string, opts: { employee?: { code: string; name: string }; sites?: string[] } = {}) {
  seq += 1;
  const email = `${role}.${seq}@example.com`;
  await User.create({
    code: `U-T${seq}`, email, name: opts.employee?.name ?? `${role} user`, role, employeeId: opts.employee?.code, employeeName: opts.employee?.name,
    sites: opts.sites ?? [], passwordHash: await hashPassword(PASSWORD), mustChangePassword: false,
  });
  const res = await request(getApp()).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, email, cookie: res.headers['set-cookie'] as unknown as string[] };
}

export const api = (token?: string) => {
  const agent = request(getApp());
  const withAuth = <T extends request.Test>(t: T) => (token ? t.set('Authorization', `Bearer ${token}`) : t);
  return {
    get: (url: string) => withAuth(agent.get(`/api/v1${url}`)),
    post: (url: string, body?: object) => withAuth(agent.post(`/api/v1${url}`)).send(body ?? {}),
    patch: (url: string, body?: object) => withAuth(agent.patch(`/api/v1${url}`)).send(body ?? {}),
    put: (url: string, body?: object) => withAuth(agent.put(`/api/v1${url}`)).send(body ?? {}),
    delete: (url: string) => withAuth(agent.delete(`/api/v1${url}`)),
  };
};
