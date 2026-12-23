import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { api, getApp, loginAs, makeEmployee, PASSWORD } from './helpers.js';
import { User } from '../src/modules/users/user.model.js';
import { Employee } from '../src/modules/hr/employees/employee.model.js';
import { LocationPing } from '../src/modules/hr/location/location.service.js';
import { AuditLog } from '../src/modules/audit/audit.model.js';
import { finalizeDueAccountDeletions } from '../src/modules/self/accountDeletion.service.js';

async function mobileEmployee() {
  const emp = await makeEmployee();
  const session = await loginAs('employee', { employee: { code: emp.code, name: emp.name } });
  return { emp, ...session };
}

describe('app account deletion', () => {
  it('rejects deletion requests that are not from the mobile app', async () => {
    const { token } = await mobileEmployee();
    const r = await request(getApp()).post('/api/v1/erp/me/account/deletion').set('Authorization', `Bearer ${token}`).send({ password: PASSWORD });
    expect(r.status).toBe(403);
  });

  it('schedules deletion, allows cancel during the grace period, then blocks login after 7 days', async () => {
    const { emp, token, email } = await mobileEmployee();
    const scheduled = await request(getApp())
      .post('/api/v1/erp/me/account/deletion')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Client', 'mobile')
      .send({ password: PASSWORD });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.data.pending).toBe(true);
    expect(scheduled.body.data.graceDays).toBe(7);

    const stillIn = await request(getApp()).post('/api/v1/auth/login').set('X-Client', 'mobile').send({ email, password: PASSWORD });
    expect(stillIn.status).toBe(200);

    const cancelled = await request(getApp())
      .post('/api/v1/erp/me/account/deletion/cancel')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Client', 'mobile');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.pending).toBe(false);

    const again = await request(getApp())
      .post('/api/v1/erp/me/account/deletion')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Client', 'mobile')
      .send({ password: PASSWORD });
    expect(again.status).toBe(200);

    const before = await User.findOne({ email }).lean();
    await Employee.updateOne(
      { code: emp.code },
      { personalEmail: 'me@example.net', emergencyPhone: '+91 90000 00000', bloodGroup: 'O+', pan: 'kept-value' },
    );
    await LocationPing.create({ employeeId: emp.code, date: '2026-01-01', at: new Date(), lat: 28.6, lng: 77.2 });
    await AuditLog.create({ action: 'Updated employee', entity: emp.code, changes: { phone: { from: null, to: emp.phone }, name: { from: null, to: emp.name } } });
    await AuditLog.create({ action: 'Created user', entity: before!.code, detail: `${email} · employee` });

    await User.updateOne({ email }, { deletionDueAt: new Date(Date.now() - 1000) });
    const blocked = await request(getApp()).post('/api/v1/auth/login').set('X-Client', 'mobile').send({ email, password: PASSWORD });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('ACCOUNT_DELETED');

    const user = await User.findOne({ employeeId: emp.code }).lean();
    const employee = await Employee.findOne({ code: emp.code }).lean();
    expect(user?.deletedAt).toBeTruthy();
    expect(user?.status).toBe('Disabled');
    // Still an employee: HR and payroll keep seeing them.
    expect(employee?.deletedAt).toBeFalsy();
    expect(employee?.status).toBe('Active');
    expect(employee?.locationTracking).toBe(false);
    expect(employee?.appAccountDeletedAt).toBeTruthy();

    // Listed as deleted on the public delete-account page.
    expect(user?.email).not.toContain(email);
    expect(user?.dataErasedAt).toBeTruthy();
    for (const field of ['email', 'phone', 'personalEmail', 'emergencyPhone', 'bloodGroup'] as const) {
      expect(employee?.[field]).toBeUndefined();
    }
    expect(await LocationPing.countDocuments({ employeeId: emp.code })).toBe(0);
    const audit = await AuditLog.find({ entity: { $in: [emp.code, user!.code] } }).lean();
    expect(JSON.stringify(audit)).not.toContain(email);
    expect(JSON.stringify(audit)).not.toContain(emp.phone);

    // Listed as kept.
    expect(employee?.name).toBe(emp.name);
    expect(employee?.pan).toBe('kept-value');
    expect(employee?.accountNo).toBeTruthy();
  });

  it('lets HR schedule and cancel a deletion requested by email', async () => {
    const { emp, token } = await mobileEmployee();
    const hr = await loginAs('hr');
    const url = `/erp/employees/${emp.code}/account-deletion`;

    expect((await api(token).post(url)).status).toBe(403);

    expect((await api(hr.token).post(url)).status).toBe(200);
    const scheduled = await api(hr.token).get(`/erp/employees/${emp.code}`);
    expect(scheduled.body.data.hasAccount).toBe(true);
    expect(scheduled.body.data.accountDeletionDueAt).toBeTruthy();

    expect((await api(hr.token).delete(url)).status).toBe(200);
    const cancelled = await api(hr.token).get(`/erp/employees/${emp.code}`);
    expect(cancelled.body.data.accountDeletionDueAt).toBeNull();

    const noLogin = await makeEmployee();
    expect((await api(hr.token).post(`/erp/employees/${noLogin.code}/account-deletion`)).status).toBe(400);
  });

  it('erases accounts that were closed before erasure existed', async () => {
    const { emp, email } = await mobileEmployee();
    const past = new Date(Date.now() - 1000);
    await User.updateOne({ email }, { deletedAt: past, deletionDueAt: past, status: 'Disabled' });

    expect((await finalizeDueAccountDeletions()).erased).toBeGreaterThanOrEqual(1);
    const employee = await Employee.findOne({ code: emp.code }).lean();
    expect(employee?.phone).toBeUndefined();
    expect(await User.exists({ email })).toBeNull();
  });
});
