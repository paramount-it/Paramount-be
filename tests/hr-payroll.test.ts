import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { api, loginAs, makeEmployee } from './helpers.js';
import { addMonths, nowIst } from '../src/modules/hr/time.js';
import { annualTax, structure, attendanceSummary } from '../src/modules/hr/payroll/payroll.engine.js';
import { registry } from '../src/core/crud/register.js';
import { Payslip } from '../src/modules/hr/payroll/payslip.model.js';

describe('payroll engine', () => {
  it('matches the ERP maths for PF cap, ESIC threshold and new-regime rebate', () => {
    const s = structure({ ctc: 50000, basicPct: 50, hraPct: 20 }, 50000, 1);
    expect(s.basic).toBe(25000);
    expect(s.pf).toBe(1800);
    expect(s.esic).toBe(0);
    expect(s.tds).toBe(0);
    expect(annualTax(2_000_000, 'New')).toBeGreaterThan(0);
    const low = structure({ ctc: 18000 }, 18000, 1);
    expect(low.esic).toBe(Math.ceil(18000 * 0.0075));
  });

  it('counts loss of pay for absences and half days', () => {
    const a = attendanceSummary('2026-02', '2025-01-01', '2026-10-01', [{ status: 'Absent' }, { status: 'Half Day' }, { status: 'Present', ot: 2 }]);
    expect(a.monthDays).toBe(28);
    expect(a.lop).toBe(1.5);
    expect(a.paidDays).toBe(26.5);
    expect(a.otHours).toBe(2);
  });
});

describe('employees, punches, leave and payroll', () => {
  it('encrypts and masks PII, and creates a login with a one-time password', async () => {
    const { token } = await loginAs('hr');
    const body = {
      name: 'Kiran Test', role: 'Site Engineer', dept: 'Operations', site: 'Noida One Corporate HQ', joining: '2025-01-06',
      phone: '+91 98111 22233', email: 'kiran.test@example.com', shiftIn: '09:00', shiftOut: '18:00', ctc: 40000,
      aadhaar: '234567890123', pan: 'ABCDE1234F', accountNo: '001122334455', loginEnabled: true, loginRole: 'employee',
    };
    const res = await api(token).post('/erp/employees', body);
    expect(res.status).toBe(201);
    expect(res.body.data.temporaryPassword).toBeTruthy();
    const id = res.body.data.employee.id;
    const { token: viewer } = await loginAs('project_coordinator');
    const seen = await api(viewer).get(`/erp/employees/${id}`);
    if (seen.status === 200) expect(seen.body.data.aadhaar).toMatch(/^XXXX XXXX 0123$/);
    const dup = await api(token).post('/erp/employees', { ...body, email: 'other@example.com', loginEnabled: false });
    expect(dup.status).toBe(409);
  });

  it('lets HR view Super Admin records but only a Super Admin add or change them', async () => {
    const boss = await makeEmployee({ role: 'Super Admin' });
    const plain = await makeEmployee();
    const { token: hr } = await loginAs('hr');
    expect((await api(hr).get(`/erp/employees/${boss.code}`)).status).toBe(200);
    expect((await api(hr).patch(`/erp/employees/${boss.code}`, { phone: '+91 98100 11111' })).status).toBe(403);
    expect((await api(hr).put(`/erp/employees/${boss.code}/tracking`, { on: true })).status).toBe(403);
    expect((await api(hr).delete(`/erp/employees/${boss.code}`)).status).toBe(403);
    expect((await api(hr).patch(`/erp/employees/${plain.code}`, { role: 'Super Admin' })).status).toBe(403);
    const created = await api(hr).post('/erp/employees', {
      name: 'New Boss', role: 'Super Admin', dept: 'Management', site: 'Noida One Corporate HQ', joining: '2025-01-06',
      phone: '+91 98111 22299', email: 'new.boss@example.com', shiftIn: '09:00', shiftOut: '18:00', ctc: 90000, loginEnabled: false,
    });
    expect(created.status).toBe(403);
    const { token: admin } = await loginAs('super_admin');
    expect((await api(admin).patch(`/erp/employees/${boss.code}`, { phone: '+91 98100 11111' })).status).toBe(200);
  });

  it('punches in and out, writing attendance; Super Admin cannot punch', async () => {
    const emp = await makeEmployee();
    const { token } = await loginAs('employee', { employee: { code: emp.code, name: emp.name } });
    const inRes = await api(token).post('/erp/me/punch/in', { mode: 'Site', location: { lat: 28.6, lng: 77.3 } });
    expect(inRes.status).toBe(200);
    expect((await api(token).post('/erp/me/punch/in', { mode: 'Site' })).status).toBe(409);
    const out = await api(token).post('/erp/me/punch/out', { locationError: 'denied' });
    expect(out.status).toBe(200);
    const att = await registry.get('attendance')!.model.findOne({ employee: emp.name, date: nowIst().date }).lean<Record<string, any>>();
    expect(att?.source).toBe('Punch');
    expect(att?.status).toBe('Half Day');
    expect(att?.mode).toBe('Site');
    expect(att?.inLoc).toMatchObject({ lat: 28.6, lng: 77.3 });
    expect(att?.outLoc ?? null).toBeNull();
    expect(att?.outLocError).toBe('denied');

    const { token: hr } = await loginAs('hr');
    const edit = await api(hr).patch(`/erp/attendance/${att!.code}`, { inLoc: { lat: 1, lng: 1 }, ot: 1 });
    expect(edit.status).toBe(200);
    expect(edit.body.data.outLocError).toBe('denied');
    const after = await registry.get('attendance')!.model.findById(att!._id).lean<Record<string, any>>();
    expect(after?.inLoc).toMatchObject({ lat: 28.6, lng: 77.3 });

    const { token: admin } = await loginAs('super_admin');
    expect((await api(admin).post('/erp/me/punch/in', { mode: 'Office' })).status).toBe(403);
  });

  it('enforces CL/SL balances and writes approved leave into attendance', async () => {
    const emp = await makeEmployee();
    const { token: hr } = await loginAs('hr');
    const tooMuch = await api(hr).post('/erp/leave', { employee: emp.name, type: 'SL', from: '2026-03-02', to: '2026-03-14' });
    expect(tooMuch.status).toBe(422);
    const lv = await api(hr).post('/erp/leave', { employee: emp.name, type: 'CL', from: '2026-03-02', to: '2026-03-04', status: 'Approved' });
    expect(lv.status).toBe(201);
    expect(lv.body.data.days).toBe(3);
    const overlap = await api(hr).post('/erp/leave', { employee: emp.name, type: 'SL', from: '2026-03-04', to: '2026-03-05' });
    expect(overlap.status).toBe(409);
    const bal = await api(hr).get(`/erp/employees/${emp.code}/leave-balance?year=2026`);
    expect(bal.body.data.CL.used).toBe(3);
    const days = await registry.get('attendance')!.model.countDocuments({ employee: emp.name, status: 'CL', deletedAt: null });
    expect(days).toBe(3);
    await api(hr).patch(`/erp/leave/${lv.body.data.id}`, { status: 'Rejected' });
    const after = await api(hr).get(`/erp/employees/${emp.code}/leave-balance?year=2026`);
    expect(after.body.data.CL.used).toBe(0);
  });

  it('pays salary with approved "With salary" claims and settles them atomically', async () => {
    const month = addMonths(nowIst().date.slice(0, 7), -1);
    const emp = await makeEmployee({ joining: '2024-01-01', ctc: 30000 });
    const { token: accounts } = await loginAs('accounts');
    const claimDate = `${month}-05`;
    const exp = await api(accounts).post('/erp/accounts/expenses', { date: claimDate, category: 'Transport', description: 'Cab', raisedBy: emp.name, amount: 700, payout: 'With salary', status: 'Approved' });
    const direct = await api(accounts).post('/erp/accounts/expenses', { date: claimDate, category: 'Plant Hire', description: 'Pump', raisedBy: emp.name, amount: 9000, payout: 'Direct to vendor', status: 'Approved' });
    const tada = await api(accounts).post('/erp/accounts/ta-da', { date: claimDate, employee: emp.name, purpose: 'Visit', amount: 300, status: 'Approved' });
    expect([exp.status, direct.status, tada.status]).toEqual([201, 201, 201]);
    expect((await api(accounts).patch(`/erp/accounts/expenses/${exp.body.data.id}`, { status: 'Paid' })).status).toBe(400);

    const { token: hr } = await loginAs('hr');
    const slip = await api(hr).get(`/erp/payroll/${month}/${emp.code}`);
    expect(slip.status).toBe(200);
    expect(slip.body.data.reimbursement).toBe(1000);
    expect(slip.body.data.net).toBe(slip.body.data.salaryNet + 1000);

    const { token: admin } = await loginAs('super_admin');
    const paid = await api(admin).post(`/erp/payroll/${month}/pay`, { employeeIds: [emp.code] }).set('Idempotency-Key', `pay-${emp.code}-test`);
    expect(paid.status).toBe(200);
    expect(paid.body.data.paid[0].claims).toBe(2);

    const e = await api(accounts).get(`/erp/accounts/expenses/${exp.body.data.id}`);
    expect(e.body.data.status).toBe('Paid');
    expect(e.body.data.settledIn).toMatch(/^PR-/);
    expect(e.body.data.settlement).toMatch(/^Paid with /);
    const d = await api(accounts).get(`/erp/accounts/expenses/${direct.body.data.id}`);
    expect(d.body.data.status).toBe('Approved');
    expect((await api(accounts).patch(`/erp/accounts/expenses/${exp.body.data.id}`, { amount: 1 })).status).toBe(409);

    const replay = await api(admin).post(`/erp/payroll/${month}/pay`, { employeeIds: [emp.code] }).set('Idempotency-Key', `pay-${emp.code}-test`);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(await Payslip.countDocuments({ employeeId: emp.code, status: 'Paid' })).toBe(1);
    expect((await api(hr).patch(`/erp/payroll/${month}/${emp.code}`, { bonus: 100 })).status).toBe(409);
  });

  it('accepts location pings only while tracking is on', async () => {
    const emp = await makeEmployee();
    const { token } = await loginAs('employee', { employee: { code: emp.code, name: emp.name } });
    const ping = { pings: [{ lat: 28.61, lng: 77.2, accuracy: 12 }] };
    expect((await api(token).post('/erp/me/location', ping)).status).toBe(409);
    const { token: hr } = await loginAs('hr');
    expect((await api(hr).put(`/erp/employees/${emp.code}/tracking`, { on: true })).status).toBe(200);
    const ok = await api(token).post('/erp/me/location', ping);
    expect(ok.body.data.accepted).toBe(1);
    const trail = await api(hr).get(`/erp/employees/${emp.code}/location?date=${nowIst().date}`);
    expect(trail.body.data.pings).toHaveLength(1);
  });

  it('flags punches away from the employee punch-in location for HR, who can approve or reject them', async () => {
    const { token: hr } = await loginAs('hr');
    const far = await makeEmployee();
    const near = await makeEmployee();
    const rule = { punchRule: 'Fixed location', punchLocation: { lat: 28.627, lng: 77.373, label: 'Sector 62, Noida' }, punchRadius: 150 };
    for (const e of [far, near]) {
      const saved = await api(hr).patch(`/erp/employees/${e.code}`, rule);
      expect(saved.status).toBe(200);
      expect(saved.body.data.employee).toMatchObject(rule);
    }
    expect((await api(hr).patch(`/erp/employees/${near.code}`, { punchRadius: 5 })).status).toBe(422);

    const { token: farToken } = await loginAs('employee', { employee: { code: far.code, name: far.name } });
    const farIn = await api(farToken).post('/erp/me/punch/in', { mode: 'Site', location: { lat: 28.637, lng: 77.373, accuracy: 20 } });
    expect(farIn.body.data.inCheck).toMatchObject({ status: 'Out of range', site: 'Sector 62, Noida', radiusM: 150 });
    expect(farIn.body.data.inCheck.distanceM).toBeGreaterThan(1000);
    expect(farIn.body.data.review).toBe('Pending');

    const date = nowIst().date;
    const Att = registry.get('attendance')!.model;
    expect((await Att.findOne({ employeeId: far.code, date }).lean<Record<string, any>>())?.geoReview).toBe('Pending');
    const rejected = await api(hr).put(`/erp/employees/${far.code}/punches/${date}/review`, { decision: 'Rejected', note: 'Not at site' });
    expect(rejected.status).toBe(200);
    const farAtt = await Att.findOne({ employeeId: far.code, date }).lean<Record<string, any>>();
    expect(farAtt).toMatchObject({ geoReview: 'Rejected', status: 'Absent', geoReviewNote: 'Not at site' });

    const { token: nearToken } = await loginAs('employee', { employee: { code: near.code, name: near.name } });
    const nearIn = await api(nearToken).post('/erp/me/punch/in', { mode: 'Office', location: { lat: 28.6286, lng: 77.373, accuracy: 60 } });
    expect(nearIn.body.data.inCheck.status).toBe('In range');
    expect(nearIn.body.data.review).toBeUndefined();
    expect((await api(hr).put(`/erp/employees/${near.code}/punches/${date}/review`, { decision: 'Approved' })).status).toBe(409);
    const nearOut = await api(nearToken).post('/erp/me/punch/out', { locationError: 'denied' });
    expect(nearOut.body.data).toMatchObject({ outCheck: { status: 'No location' }, review: 'Pending' });
    expect((await api(nearToken).post('/erp/me/punch/undo-out')).body.data.review).toBeUndefined();
  });

  it('builds one day view (punch, stops, distance) shared by the ERP and the app', async () => {
    // Pings go back 50 minutes; pin the clock to midday IST so they never cross into yesterday.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${nowIst().date}T12:00:00+05:30`) });
    onTestFinished(() => { vi.useRealTimers(); });
    const emp = await makeEmployee();
    const { token } = await loginAs('employee', { employee: { code: emp.code, name: emp.name } });
    const { token: hr } = await loginAs('hr');
    await api(hr).put(`/erp/employees/${emp.code}/tracking`, { on: true });
    expect((await api(token).get('/erp/me/location/config')).body.data).toMatchObject({ tracking: true, punchedIn: false, shouldTrack: false, intervalSec: 300 });
    await api(token).post('/erp/me/punch/in', { mode: 'Field Visit', location: { lat: 28.6, lng: 77.3, accuracy: 10 } });
    expect((await api(token).get('/erp/me/location/config')).body.data.shouldTrack).toBe(true);

    const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60000).toISOString();
    const pings = [
      ...[50, 45, 40, 35].map((m) => ({ lat: 28.6, lng: 77.3, accuracy: 15, at: at(m), source: 'app' as const, battery: 80 })),
      { lat: 28.61, lng: 77.31, accuracy: 20, at: at(30), source: 'app' as const },
      { lat: 28.62, lng: 77.32, accuracy: 20, at: at(25), source: 'app' as const },
      { lat: 28.9, lng: 77.6, accuracy: 900, at: at(22), source: 'app' as const },
      { lat: 28.63, lng: 77.33, accuracy: 20, at: at(20), source: 'app' as const },
    ];
    expect((await api(token).post('/erp/me/location', { pings })).body.data.accepted).toBe(pings.length);

    const date = nowIst().date;
    const mine = await api(token).get(`/erp/me/location/day?date=${date}`);
    expect(mine.status).toBe(200);
    const day = mine.body.data;
    expect(day.punch).toMatchObject({ mode: 'Field Visit', inLoc: { lat: 28.6, lng: 77.3 }, out: null });
    expect(day.pings).toHaveLength(pings.length);
    expect(day.stops).toHaveLength(1);
    expect(day.stops[0]).toMatchObject({ minutes: 15, pings: 4, address: null });
    expect(day.summary.distanceKm).toBeGreaterThan(3);
    expect(day.summary.distanceKm).toBeLessThan(6);
    expect(day.path).toHaveLength(pings.length - 1);

    const hrView = await api(hr).get(`/erp/employees/${emp.code}/location/day?date=${date}`);
    expect(hrView.body.data.summary).toEqual(day.summary);
    expect((await api(hr).get(`/erp/employees/${emp.code}/location/dates?from=${date}&to=${date}`)).body.data).toEqual([{ date, pings: pings.length, punched: true }]);
    expect((await api(token).get(`/erp/employees/${emp.code}/location/day?date=${date}`)).status).toBe(403);
    expect((await api(token).get('/erp/maps/config')).body.data).toMatchObject({ browserKey: null, addresses: false });
  });
});
