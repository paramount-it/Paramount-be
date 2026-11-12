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

describe('named contractor attendance', () => {
  it('stores contractor workers by name and keeps typed counts off named gangs', async () => {
    const { token } = await loginAs('super_admin');
    const date = '2026-10-21';
    const worker = await api(token).post('/erp/labour-register', {
      name: 'Named Test Worker', contractor: 'Kaveri Electricals', skill: 'Electrician', site: 'Max Hospital — Main Site',
      payType: 'Daily Wage', dailyWage: 700, joiningDate: '2026-10-01',
    });
    expect(worker.status).toBe(201);
    const id = worker.body.data.id;

    expect((await api(token).put(`/erp/labour/attendance/${date}`, { paramount: { [id]: 'Present' } })).status).toBe(200);
    const marks = await api(token).get(`/erp/labour/attendance?from=${date}&to=${date}&workerId=${id}`);
    expect(marks.body.data).toEqual([{ date, workerId: id, status: 'Present' }]);

    const gang = await api(token).post('/erp/manpower', {
      date, site: 'Max Hospital — Main Site', contractor: 'Kaveri Electricals', deployed: 1, present: 1, countedFrom: 'Named workers',
    });
    expect(gang.status).toBe(201);
    expect((await api(token).put(`/erp/labour/attendance/${date}`, { gangs: { [gang.body.data.id]: 4 } })).status).toBe(400);
  });
});

describe('material lookups', () => {
  it('lists Material Master rows with unit and rate for purchase forms', async () => {
    const { token } = await loginAs('super_admin');
    const name = `Lookup Test Cement ${Date.now()}`;
    expect((await api(token).post('/erp/materials', { name, category: 'Cement', unit: 'Bag', rate: 410 })).status).toBe(201);
    const res = await api(token).get('/erp/lookups');
    expect(res.status).toBe(200);
    expect(res.body.data.MATERIAL_NAMES).toContain(name);
    expect(res.body.data.materials).toContainEqual(expect.objectContaining({ name, unit: 'Bag', rate: 410 }));
  });
});

describe('stock ledger', () => {
  it('moves Site Stock from approved movements and closes the purchase order', async () => {
    const { token } = await loginAs('super_admin');
    const material = `Ledger Test Sand ${Date.now()}`;
    const [siteA, siteB] = ['Ledger Site A', 'Ledger Site B'];
    expect((await api(token).post('/erp/materials', { name: material, category: 'Aggregates', unit: 'Cum', rate: 2000, minStock: 10 })).status).toBe(201);
    const po = await api(token).post('/erp/purchase', { type: 'Order', date: '2026-10-01', material, quantity: 40, unit: 'Cum', status: 'Approved' });
    expect(po.status).toBe(201);
    const stock = async (site: string) =>
      (await api(token).get(`/erp/inventory?limit=50&q=${encodeURIComponent(material)}`)).body.data.find((r: { site: string }) => r.site === site);
    const move = (body: object) => api(token).post('/erp/receiving', { date: '2026-10-02', material, ...body });

    const pending = await move({ type: 'Inward', site: siteA, quantity: 40, reference: po.body.data.id, status: 'Pending' });
    expect(pending.status).toBe(201);
    expect(await stock(siteA)).toBeUndefined();

    expect((await api(token).patch(`/erp/receiving/${pending.body.data.id}`, { status: 'Approved' })).status).toBe(200);
    expect(await stock(siteA)).toMatchObject({ opening: 0, received: 40, issued: 0, closing: 40, alert: 'OK' });
    expect((await api(token).get(`/erp/purchase/${po.body.data.id}`)).body.data.status).toBe('Received');

    expect((await move({ type: 'Transfer', site: siteA, quantity: 5, status: 'Approved' })).status).toBe(422);
    expect((await move({ type: 'Transfer', site: siteA, toSite: siteB, quantity: 35, status: 'Approved' })).status).toBe(201);
    expect(await stock(siteA)).toMatchObject({ issued: 35, closing: 5, alert: 'Low' });
    expect(await stock(siteB)).toMatchObject({ received: 35, closing: 35 });

    const edit = await api(token).patch(`/erp/inventory/${(await stock(siteA)).id}`, { closing: 999, opening: 10 });
    expect(edit.status).toBe(200);
    expect(edit.body.data.closing).toBe(15);

    expect((await api(token).delete(`/erp/receiving/${pending.body.data.id}`)).status).toBe(204);
    expect((await api(token).get(`/erp/purchase/${po.body.data.id}`)).body.data.status).toBe('Approved');
  });
});

describe('MB sheets on bills', () => {
  it('only bills approved sheets, once per register', async () => {
    const { token } = await loginAs('super_admin');
    const tag = Date.now();
    const [done, draft] = [`MB-A${tag}`, `MB-D${tag}`];
    const measure = (mbSheet: string, status: string) =>
      api(token).post('/erp/measurements', { mbSheet, project: 'Billing Test Project', item: 'PCC', quantity: 10, unit: 'Cum', rate: 100, status });
    expect((await measure(done, 'Approved')).status).toBe(201);
    expect((await measure(draft, 'Draft')).status).toBe(201);
    const bill = (raNo: string, mbRef: string) =>
      api(token).post('/erp/billing/client', { project: 'Billing Test Project', raNo, billDate: '2026-10-20', amount: 1000, mbRef });

    const first = await bill(`RA-1-${tag}`, `${done}, Client letter 12 Oct`);
    expect(first.status).toBe(201);
    const again = await bill(`RA-2-${tag}`, done.toLowerCase());
    expect(again.status).toBe(422);
    expect(JSON.stringify(again.body)).toContain(`RA-1-${tag}`);
    expect((await bill(`RA-3-${tag}`, draft)).status).toBe(422);

    expect((await api(token).patch(`/erp/billing/client/${first.body.data.id}`, { amount: 1200 })).status).toBe(200);
    expect((await api(token).post('/erp/billing/contractor', { contractor: 'Akash Builders', billNo: `CB-${tag}`, billDate: '2026-10-20', amount: 800, mbRef: done })).status).toBe(201);
    expect((await api(token).delete(`/erp/billing/client/${first.body.data.id}`)).status).toBe(204);
    expect((await bill(`RA-4-${tag}`, done)).status).toBe(201);
  });
});

describe('invoice register', () => {
  it('rejects the same invoice number twice for one party', async () => {
    const { token } = await loginAs('super_admin');
    const number = `TAX/${Date.now()}`;
    const invoice = (party: string, no = number) =>
      api(token).post('/erp/accounts/invoices', { type: 'Vendor', party, number: no, date: '2026-10-20', amount: 5000 });
    const first = await invoice('Shree Cement Traders');
    expect(first.status).toBe(201);
    const repeat = await invoice('shree cement traders ', ` ${number.toLowerCase()}`);
    expect(repeat.status).toBe(409);
    expect(JSON.stringify(repeat.body)).toContain(first.body.data.id);
    expect((await invoice('Another Supplier')).status).toBe(201);
    expect((await api(token).patch(`/erp/accounts/invoices/${first.body.data.id}`, { amount: 5200 })).status).toBe(200);
  });
});

describe('field visits', () => {
  it('stores the visiting employee from the employee list, or an outside name as typed', async () => {
    const emp = await makeEmployee({ role: 'Marketing', dept: 'Marketing' });
    const { token } = await loginAs('marketing');
    const visit = (body: object) => api(token).post('/erp/marketing/visits', { date: '2026-10-27', company: 'Lemon Tree Hotels', location: 'Gurugram', ...body });
    const mine = await visit({ employeeId: emp.code });
    expect(mine.status).toBe(201);
    expect(mine.body.data).toMatchObject({ employee: emp.name, employeeId: emp.code });
    const outside = await visit({ employee: 'Agent — R. Mehta' });
    expect(outside.body.data).toMatchObject({ employee: 'Agent — R. Mehta', employeeId: '' });
    expect((await visit({ employeeId: 'E-0000' })).status).toBe(422);
    expect((await visit({})).status).toBe(422);
  });
});

describe('onboarding from recruitment', () => {
  it('onboards a selected candidate once and marks them Joined on completion', async () => {
    const { token } = await loginAs('hr');
    const cand = await api(token).post('/erp/recruitment', { position: 'Site Engineer', candidate: `Onboard Test ${Date.now()}`, stage: 'Selected' });
    expect(cand.status).toBe(201);
    const ref = cand.body.data.id;

    const onb = await api(token).post('/erp/onboarding', { candidateRef: ref.toLowerCase(), employee: cand.body.data.candidate, position: 'Site Engineer' });
    expect(onb.status).toBe(201);
    expect(onb.body.data).toMatchObject({ candidateRef: ref, employee: cand.body.data.candidate });
    expect((await api(token).post('/erp/onboarding', { candidateRef: ref, employee: 'Again' })).status).toBe(409);
    expect((await api(token).post('/erp/onboarding', { candidateRef: 'REC-99999', employee: 'Nobody' })).status).toBe(422);
    expect((await api(token).post('/erp/onboarding', { employee: 'Direct Hire' })).status).toBe(201);

    expect((await api(token).patch(`/erp/onboarding/${onb.body.data.id}`, { status: 'Completed' })).status).toBe(200);
    expect((await api(token).get(`/erp/recruitment/${ref}`)).body.data).toMatchObject({ stage: 'Joined', status: 'Closed' });

    const emp = await makeEmployee();
    expect((await api(token).patch(`/erp/onboarding/${onb.body.data.id}`, { employeeRef: 'E-00000' })).status).toBe(422);
    const linked = await api(token).patch(`/erp/onboarding/${onb.body.data.id}`, { employeeRef: emp.code.toLowerCase() });
    expect(linked.status).toBe(200);
    expect(linked.body.data.employeeRef).toBe(emp.code);
  });
});

describe('HR letters', () => {
  it('issues offers to candidates and keeps statuses per letter type', async () => {
    const { token } = await loginAs('hr');
    const cand = await api(token).post('/erp/recruitment', { position: 'Site Engineer', candidate: `Offer Test ${Date.now()}`, stage: 'Selected' });
    const ref = cand.body.data.id;
    const letter = (body: object) => api(token).post('/erp/hr-letters', { subject: 'Letter', date: '2026-10-31', ...body });

    const offer = await letter({ type: 'Offer', candidateRef: ref, employee: cand.body.data.candidate, status: 'Issued' });
    expect(offer.status).toBe(201);
    expect(offer.body.data).toMatchObject({ candidateRef: ref, employee: cand.body.data.candidate, employeeId: '' });
    expect((await api(token).get(`/erp/recruitment/${ref}`)).body.data.stage).toBe('Offer');
    expect((await api(token).patch(`/erp/hr-letters/${offer.body.data.id}`, { status: 'Accepted' })).status).toBe(200);
    expect((await api(token).patch(`/erp/hr-letters/${offer.body.data.id}`, { status: 'Acknowledged' })).status).toBe(422);

    const emp = await makeEmployee();
    const warning = await letter({ type: 'Show-Cause Notice', employeeId: emp.code, candidateRef: ref });
    expect(warning.status).toBe(201);
    expect(warning.body.data).toMatchObject({ employee: emp.name, employeeId: emp.code, candidateRef: '' });
    expect((await letter({ type: 'Termination', employeeId: emp.code, status: 'Accepted' })).status).toBe(422);
    expect((await letter({ type: 'Experience', employee: 'Former Staff — A. Kumar', status: 'Issued' })).status).toBe(201);
  });
});

describe('engagement notifications', () => {
  it('notifies the chosen audience once when a communication is published', async () => {
    const { token: hr } = await loginAs('hr');
    const { token: accounts } = await loginAs('accounts');
    const siteEmp = await makeEmployee();
    const officeEmp = await makeEmployee({ site: 'Head Office — Krishna Nagar' });
    const { token: siteStaff } = await loginAs('employee', { employee: { code: siteEmp.code, name: siteEmp.name } });
    const { token: officeStaff } = await loginAs('employee', { employee: { code: officeEmp.code, name: officeEmp.name } });
    const titles = async (token: string) => ((await api(token).get('/erp/notifications?limit=100')).body.data as Array<{ title: string }>).map((n) => n.title);
    const tag = Date.now();

    const hrOnly = await api(hr).post('/erp/hr-engagement', { date: '2026-11-01', type: 'Notice', title: `HR review ${tag}`, audience: 'HR', message: 'Bring files', status: 'Planned' });
    expect(hrOnly.status).toBe(201);
    expect(await titles(hr)).not.toContain(`Notice: HR review ${tag}`);
    await api(hr).patch(`/erp/hr-engagement/${hrOnly.body.data.id}`, { status: 'Published' });
    await api(hr).patch(`/erp/hr-engagement/${hrOnly.body.data.id}`, { message: 'Bring files and ID' });
    expect((await titles(hr)).filter((t) => t === `Notice: HR review ${tag}`)).toHaveLength(1);
    expect(await titles(accounts)).not.toContain(`Notice: HR review ${tag}`);

    await api(hr).post('/erp/hr-engagement', { date: '2026-11-02', type: 'Training', title: `Scaffold safety ${tag}`, audience: 'Site Team', status: 'Published' });
    expect(await titles(siteStaff)).toContain(`Training: Scaffold safety ${tag}`);
    expect(await titles(officeStaff)).not.toContain(`Training: Scaffold safety ${tag}`);

    await api(hr).post('/erp/hr-engagement', { date: '2026-11-03', type: 'Celebration', title: `Diwali ${tag}`, audience: 'All', status: 'Published' });
    expect(await titles(officeStaff)).toContain(`Celebration: Diwali ${tag}`);
    expect(await titles(accounts)).toContain(`Celebration: Diwali ${tag}`);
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

describe('self-service leave', () => {
  it('lets any employee apply, list and withdraw their own leave', async () => {
    const emp = await makeEmployee({ role: 'Accounts' });
    const { token } = await loginAs('accounts', { employee: { code: emp.code, name: emp.name } });

    const res = await api(token).post('/erp/me/leave', { type: 'CL', from: '2026-12-07', to: '2026-12-08', reason: 'Family function' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ type: 'CL', days: 2, status: 'Pending' });
    const id = res.body.data.id as string;

    expect((await api(token).post('/erp/me/leave', { type: 'CL', from: '2026-12-08', to: '2026-12-08', reason: 'Again' })).status).toBe(409);
    expect((await api(token).post('/erp/me/leave', { type: 'CL', from: '2026-12-06', to: '2026-12-06', reason: 'Sunday only' })).status).toBe(422);

    let approval: { status: string } | null = null;
    for (let i = 0; i < 50 && !approval; i++) {
      await bus.flush();
      approval = await Approval.findOne({ module: 'leave', entity: id }).lean<{ status: string }>();
      if (!approval) await new Promise((r) => setTimeout(r, 20));
    }
    expect(approval?.status).toBe('Pending');

    expect((await api(token).get('/erp/me/leave')).body.data.map((l: { id: string }) => l.id)).toContain(id);
    expect((await api(token).get('/erp/me/leave-balance')).body.data.CL.available).toBeGreaterThan(0);

    expect((await api(token).delete(`/erp/me/leave/${id}`)).status).toBe(204);
    expect((await api(token).get('/erp/me/leave')).body.data.map((l: { id: string }) => l.id)).not.toContain(id);
  });
});

describe('self-service grievances', () => {
  it('lets any employee raise a grievance that only they and HR can see', async () => {
    const author = await makeEmployee({ role: 'Accounts' });
    const colleague = await makeEmployee({ role: 'Site Engineer' });
    const { token } = await loginAs('accounts', { employee: { code: author.code, name: author.name } });
    const { token: other } = await loginAs('employee', { employee: { code: colleague.code, name: colleague.name } });
    const { token: hr } = await loginAs('hr');

    const bad = await api(token).post('/erp/me/grievances', { category: 'Salary', subject: 'Hi', details: 'short' });
    expect(bad.status).toBe(422);
    const res = await api(token).post('/erp/me/grievances', { category: 'Salary', subject: 'Overtime unpaid', details: 'October overtime is missing from my payslip.' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ category: 'Salary', subject: 'Overtime unpaid', status: 'Open' });
    const id = res.body.data.id as string;

    expect((await api(token).get('/erp/me/grievances')).body.data.map((g: { id: string }) => g.id)).toContain(id);
    expect((await api(other).get('/erp/me/grievances')).body.data.map((g: { id: string }) => g.id)).not.toContain(id);
    expect((await api(other).get('/erp/hr-grievances?limit=100')).body.data.map((g: { id: string }) => g.id)).not.toContain(id);
    const seenByHr = (await api(hr).get('/erp/hr-grievances?limit=100')).body.data.find((g: { id: string }) => g.id === id);
    expect(seenByHr).toMatchObject({ employee: author.name, routedTo: 'HR' });
  });
});

describe('site scoping', () => {
  it('shows site managers only their assigned projects, sites and dropdowns', async () => {
    const { token: admin } = await loginAs('super_admin');
    const lead = await makeEmployee({ role: 'Site Manager' });
    const [mine, other, managed, done] = ['Scope Mine', 'Scope Other', 'Scope Managed', 'Scope Done'];
    for (const name of [mine, other, done]) expect((await api(admin).post('/erp/projects', { name, client: 'C', site: `${name} Address` })).status).toBe(201);
    expect((await api(admin).post('/erp/projects', { name: managed, client: 'C', site: `${managed} Address`, managerId: lead.code })).status).toBe(201);
    await api(admin).post('/erp/projects', { name: `${done} Closed`, client: 'C', site: `${done} Closed Address`, status: 'Completed' });
    for (const project of [mine, other, managed]) {
      expect((await api(admin).post('/erp/budget-cost', { project, head: 'Material', budget: 1000 })).status).toBe(201);
      expect((await api(admin).post('/erp/sites', { name: `${project} Site`, project, location: project })).status).toBe(201);
    }

    const { token } = await loginAs('site_manager', { employee: { code: lead.code, name: lead.name }, sites: [mine] });
    const projectsOf = async (url: string, key: string) => ((await api(token).get(url)).body.data as Array<Record<string, string>>).map((r) => r[key]);

    const budgets = await projectsOf('/erp/budget-cost?limit=100', 'project');
    expect(budgets).toEqual(expect.arrayContaining([mine, managed]));
    expect(budgets).not.toContain(other);
    const sites = await projectsOf('/erp/sites?limit=100', 'name');
    expect(sites).toEqual(expect.arrayContaining([`${mine} Site`, `${managed} Site`]));
    expect(sites).not.toContain(`${other} Site`);
    expect((await api(token).post('/erp/budget-cost', { project: other, head: 'Labour', budget: 5 })).status).toBe(403);

    const lookups = (await api(token).get('/erp/lookups')).body.data;
    expect(lookups.PROJECT_NAMES).toEqual(expect.arrayContaining([mine, managed]));
    expect(lookups.PROJECT_NAMES).not.toContain(other);
    expect(lookups.SITE_SHORT).not.toContain(`${other} Site`);

    const all = (await api(admin).get('/erp/lookups')).body.data;
    expect(all.PROJECT_NAMES).toEqual(expect.arrayContaining([mine, other, managed]));
    expect(all.PROJECT_NAMES).not.toContain(`${done} Closed`);
  });

  it('shows a site supervisor the project and site they supervise', async () => {
    const { token: admin } = await loginAs('super_admin');
    const sup = await makeEmployee({ role: 'Site Supervisor' });
    const [theirs, notTheirs] = ['Sup Project A', 'Sup Project B'];
    for (const name of [theirs, notTheirs]) expect((await api(admin).post('/erp/projects', { name, client: 'C', site: `${name} Address` })).status).toBe(201);
    expect((await api(admin).post('/erp/sites', { name: `${theirs} Site`, project: theirs, location: theirs, supervisorId: sup.code })).status).toBe(201);
    expect((await api(admin).post('/erp/sites', { name: `${notTheirs} Site`, project: notTheirs, location: notTheirs })).status).toBe(201);

    const { token } = await loginAs('site_supervisor', { employee: { code: sup.code, name: sup.name } });
    const names = async (url: string) => ((await api(token).get(url)).body.data as Array<{ name: string }>).map((r) => r.name);
    expect(await names('/erp/projects?limit=100')).toEqual([theirs]);
    expect(await names('/erp/sites?limit=100')).toEqual([`${theirs} Site`]);
  });

  it('shows only the blocks a supervisor is named on, plus every block of their account project', async () => {
    const { token: admin } = await loginAs('super_admin');
    const sup = await makeEmployee({ role: 'Site Supervisor' });
    const [home, shared] = ['Block Home Project', 'Block Shared Project'];
    for (const name of [home, shared]) expect((await api(admin).post('/erp/projects', { name, client: 'C', site: `${name} Address` })).status).toBe(201);
    const site = (name: string, project: string, extra: object = {}) => api(admin).post('/erp/sites', { name, project, location: project, ...extra });
    await site('Home Block 1', home);
    await site('Home Block 2', home);
    await site('Shared Block Mine', shared, { supervisorId: sup.code });
    await site('Shared Block Theirs', shared);

    const { token } = await loginAs('site_supervisor', { employee: { code: sup.code, name: sup.name }, sites: [home] });
    const names = ((await api(token).get('/erp/sites?limit=100')).body.data as Array<{ name: string }>).map((r) => r.name).sort();
    expect(names).toEqual(['Home Block 1', 'Home Block 2', 'Shared Block Mine']);
    const projects = ((await api(token).get('/erp/projects?limit=100')).body.data as Array<{ name: string }>).map((r) => r.name).sort();
    expect(projects).toEqual([home, shared]);
  });
});
