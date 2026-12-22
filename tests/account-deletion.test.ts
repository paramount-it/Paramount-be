import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { getApp, loginAs, makeEmployee, PASSWORD } from './helpers.js';
import { User } from '../src/modules/users/user.model.js';
import { Employee } from '../src/modules/hr/employees/employee.model.js';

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

    await User.updateOne({ email }, { deletionDueAt: new Date(Date.now() - 1000) });
    const blocked = await request(getApp()).post('/api/v1/auth/login').set('X-Client', 'mobile').send({ email, password: PASSWORD });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('ACCOUNT_DELETED');

    const user = await User.findOne({ employeeId: emp.code }).lean();
    const employee = await Employee.findOne({ code: emp.code }).lean();
    expect(user?.deletedAt).toBeTruthy();
    expect(user?.status).toBe('Disabled');
    expect(employee?.deletedAt).toBeTruthy();
    expect(employee?.status).toBe('Inactive');
  });
});
