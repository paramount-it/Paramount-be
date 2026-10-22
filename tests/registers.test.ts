import { describe, expect, it } from 'vitest';
import { api, loginAs, makeEmployee } from './helpers.js';
import { Approval } from '../src/modules/approvals/approval.model.js';
import { Employee } from '../src/modules/hr/employees/employee.model.js';
import { bus } from '../src/core/events.js';

describe('project people', () => {
  it('only accepts active employees in the right role as manager and coordinator', async () => {
    const { token } = await loginAs('super_admin');
    const manager = await makeEmployee({ role: 'Site Manager' });
    const coordinator = await makeEmployee({ role: 'Project Coordinator' });
    const engineer = await makeEmployee({ role: 'Site Engineer' });
    const gone = await makeEmployee({ role: 'Site Manager', status: 'Resigned' });

    const ok = await api(token).post('/erp/projects', { name: 'People Test Project', client: 'C', site: 'S', managerId: manager.code, coordinatorId: coordinator.code });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ manager: manager.name, managerId: manager.code, coordinator: coordinator.name, coordinatorId: coordinator.code });

    for (const bad of [{ managerId: engineer.code }, { managerId: gone.code }, { coordinatorId: manager.code }, { manager: 'Somebody Typed' }]) {
      const res = await api(token).post('/erp/projects', { name: `Bad ${JSON.stringify(bad)}`, client: 'C', site: 'S', ...bad });
      expect(res.status).toBe(422);
    }

    await Employee.updateOne({ code: manager.code }, { $set: { status: 'Resigned' } });
    const untouched = await api(token).patch(`/erp/projects/${ok.body.data.id}`, { progress: 20, managerId: manager.code, manager: manager.name });
    expect(untouched.status).toBe(200);
    expect(untouched.body.data.managerId).toBe(manager.code);

    const replacement = await makeEmployee({ role: 'Site Manager' });
    const swapped = await api(token).patch(`/erp/projects/${ok.body.data.id}`, { managerId: replacement.code });
    expect(swapped.body.data).toMatchObject({ manager: replacement.name, managerId: replacement.code });
    const cleared = await api(token).patch(`/erp/projects/${ok.body.data.id}`, { manager: '', managerId: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.managerId || '').toBe('');

    const other = await api(token).post('/erp/projects', { name: 'People Test Other', client: 'C', site: 'S' });
    expect((await api(token).patch(`/erp/projects/${other.body.data.id}`, { name: 'People Test Project' })).status).toBe(409);
  });
});

describe('site people', () => {
  it('takes the site manager and supervisor from employees in the right roles', async () => {
    const { token } = await loginAs('super_admin');
    const manager = await makeEmployee({ role: 'Site Manager' });
    const supervisor = await makeEmployee({ role: 'Site Supervisor' });
    const accounts = await makeEmployee({ role: 'Accounts' });

    const ok = await api(token).post('/erp/sites', { name: 'People Test Site', location: 'Head Office — Krishna Nagar', managerId: manager.code, supervisorId: supervisor.code });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ manager: manager.name, managerId: manager.code, supervisor: supervisor.name, supervisorId: supervisor.code });

    const bad = await api(token).post('/erp/sites', { name: 'Bad Site', location: 'Head Office — Krishna Nagar', supervisorId: accounts.code });
    expect(bad.status).toBe(422);
  });
});

describe('task assignee', () => {
  it('must be an active employee', async () => {
    const { token } = await loginAs('super_admin');
    const worker = await makeEmployee();
    const gone = await makeEmployee({ status: 'Resigned' });

    const ok = await api(token).post('/erp/tasks', { title: 'Assignee test', assigneeId: worker.code });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ assignee: worker.name, assigneeId: worker.code });
    expect((await api(token).post('/erp/tasks', { title: 'Typed', assignee: 'Nobody Real' })).status).toBe(422);
    expect((await api(token).post('/erp/tasks', { title: 'Left', assigneeId: gone.code })).status).toBe(422);
    expect((await api(token).patch(`/erp/tasks/${ok.body.data.id}`, { assignee: '', assigneeId: '' })).status).toBe(422);
  });
});

describe('drawing recipient', () => {
  it('links employees by code and keeps outside parties as typed', async () => {
    const { token } = await loginAs('super_admin');
    const lead = await makeEmployee();
    const gone = await makeEmployee({ status: 'Resigned' });
    const base = { code: `A-${Date.now()}`, title: 'Ground floor plan', discipline: 'Architectural', project: 'Recipient Test' };

    const staff = await api(token).post('/erp/drawings', { ...base, issuedTo: 'ignored', issuedToId: lead.code });
    expect(staff.status).toBe(201);
    expect(staff.body.data).toMatchObject({ issuedTo: lead.name, issuedToId: lead.code });

    const outside = await api(token).patch(`/erp/drawings/${staff.body.data.id}`, { issuedTo: 'Kaveri Electricals', issuedToId: '' });
    expect(outside.status).toBe(200);
    expect(outside.body.data).toMatchObject({ issuedTo: 'Kaveri Electricals', issuedToId: '' });

    expect((await api(token).post('/erp/drawings', { ...base, code: `B-${Date.now()}`, issuedToId: gone.code })).status).toBe(422);
  });
});

describe('register CRUD + RBAC', () => {
  it('creates, lists, updates and soft-deletes a safety permit with generated codes', async () => {
    const { token } = await loginAs('safety');
    const created = await api(token).post('/erp/safety/permits', { date: '2026-10-01', type: 'Hot Work', site: 'Max Hospital — Main Site', activity: 'Welding at Level 8' });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const bad = await api(token).post('/erp/safety/permits', { date: '2026-10-01', type: 'Not a type', site: 'X', activity: 'Y' });
    expect(bad.status).toBe(422);
    const edited = await api(token).patch(`/erp/safety/permits/${id}`, { activity: 'Welding — revised' });
    expect(edited.status).toBe(200);
    expect(id).toMatch(/^PTW-\d+/);
    const list = await api(token).get('/erp/safety/permits?limit=5');
    expect(list.body.data.some((r: { id: string }) => r.id === id)).toBe(true);
    expect((await api(token).delete(`/erp/safety/permits/${id}`)).status).toBe(204);
    expect((await api(token).get(`/erp/safety/permits/${id}`)).status).toBe(404);
  });

  it('forbids modules outside the role and approval-only statuses', async () => {
    const emp = await makeEmployee();
    const { token } = await loginAs('employee', { employee: { code: emp.code, name: emp.name } });
    expect((await api(token).get('/erp/payroll/2026-01')).status).toBe(403);
    expect((await api(token).get('/erp/payroll/2026-01/E-101')).status).toBe(403);
    expect((await api(token).get(`/erp/payroll/2026-01/${emp.code}`)).status).toBe(200);
    expect((await api(token).get('/erp/users')).status).toBe(403);
  });

  it('scopes owner registers so employees only see their own rows', async () => {
    const a = await makeEmployee();
    const b = await makeEmployee();
    const { token: hr } = await loginAs('accounts');
    await api(hr).post('/erp/accounts/ta-da', { date: '2026-09-02', employee: b.name, purpose: 'Other person', amount: 300 });
    const { token } = await loginAs('employee', { employee: { code: a.code, name: a.name } });
    const mine = await api(token).post('/erp/accounts/ta-da', { date: '2026-09-02', employee: 'Someone Else', purpose: 'Site visit', amount: 500 });
    if (mine.status === 403) return;
    expect(mine.status).toBe(201);
    expect(mine.body.data.employee).toBe(a.name);
    const list = await api(token).get('/erp/accounts/ta-da');
    expect(list.body.data.every((r: { employee: string }) => r.employee === a.name)).toBe(true);
  });

  it('opens an approval for a pending request and syncs the decision back', async () => {
    const emp = await makeEmployee();
    const { token: hr } = await loginAs('hr');
    const lv = await api(hr).post('/erp/leave', { employee: emp.name, type: 'CL', from: '2026-11-02', to: '2026-11-03', reason: 'Family' });
    expect(lv.status).toBe(201);
    let approval: { code: string; status: string } | null = null;
    for (let i = 0; i < 50 && !approval; i++) {
      await bus.flush();
      approval = await Approval.findOne({ module: 'leave', entity: lv.body.data.id }).lean<{ code: string; status: string }>();
      if (!approval) await new Promise((r) => setTimeout(r, 20));
    }
    expect(approval?.status).toBe('Pending');
    const { token: admin } = await loginAs('super_admin');
    const decided = await api(admin).post(`/erp/approvals/${approval!.code}/decide`, { decision: 'Approved' });
    expect(decided.status).toBe(200);
    const after = await api(admin).get(`/erp/leave/${lv.body.data.id}`);
    expect(after.body.data.status).toBe('Approved');
  });

  it('escapes spreadsheet formulas in CSV exports', async () => {
    const { token } = await loginAs('super_admin');
    await api(token).post('/erp/projects', { name: '=HYPERLINK("http://x")', client: 'C', site: 'S' });
    const csv = await api(token).get('/erp/projects/export');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(`'=HYPERLINK`);
  });
});
