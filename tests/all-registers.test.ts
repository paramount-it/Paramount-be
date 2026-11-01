import { describe, expect, it } from 'vitest';
import { api, loginAs, makeEmployee } from './helpers.js';
import { ALL_REGISTERS } from '../src/modules/index.js';
import type { FieldDef } from '../src/core/crud/fields.js';
import { runSeed } from '../src/seed/index.js';
import { Employee } from '../src/modules/hr/employees/employee.model.js';
import { loadSnapshot } from '../src/seed/snapshot.js';

const DECISIONS = new Set(['Approved', 'Rejected', 'Verified', 'Paid', 'Closed', 'Certified']);

function sample(f: FieldDef, i: number): unknown {
  switch (f.type) {
    case 'date': return `2026-0${(i % 8) + 1}-1${i % 9}`;
    case 'time': return '09:30';
    case 'month': return '2026-09';
    case 'number': return 5;
    case 'email': return 'someone@example.com';
    case 'select': return f.options?.find((o) => !DECISIONS.has(o)) ?? f.options?.[0] ?? 'Sample';
    default: return `Sample ${f.label}`;
  }
}

describe('every register (generated + dedicated)', () => {
  it('is mounted and supports create → read → list → update → delete', async () => {
    const { token } = await loginAs('super_admin');
    const failures: string[] = [];
    let i = 0;
    for (const reg of ALL_REGISTERS) {
      i += 1;
      const staffKeys = new Set(reg.fields.flatMap((f) => (f.staff ? [f.key, f.staff.idKey] : [])));
      const body = Object.fromEntries(reg.fields.filter((f) => f.type !== 'file' && !staffKeys.has(f.key)).map((f) => [f.key, sample(f, i)]));
      for (const f of reg.fields) if (f.required && f.staff?.allowOther) body[f.key] = `Outside Person ${i}`;
      if (reg.meta.module === 'leave') Object.assign(body, { type: 'CL', from: '2026-05-04', to: '2026-05-04', employee: `Leave Person ${i}` });
      if (reg.meta.module === 'onboarding' || reg.meta.module === 'hr_letters') Object.assign(body, { candidateRef: '' });
      if (reg.meta.module === 'attendance') Object.assign(body, { in: '09:00', out: '18:00' });
      if (reg.meta.module === 'projects') Object.assign(body, { progress: 10, start: '2026-01-01', end: '2026-12-31' });
      if (reg.meta.module === 'tasks') Object.assign(body, { start: '2026-01-01', due: '2026-01-05', assigneeId: (await makeEmployee()).code });
      const base = `/erp${reg.meta.path}`;
      const c = await api(token).post(base, body);
      if (c.status !== 201) {
        failures.push(`${reg.meta.module} create ${c.status} ${JSON.stringify(c.body.error?.details ?? c.body.error?.message)}`);
        continue;
      }
      const id = c.body.data.id;
      if (!String(id).startsWith(`${reg.meta.prefix}-`)) failures.push(`${reg.meta.module} id ${id} (prefix ${reg.meta.prefix})`);
      const checks = [
        ['get', (await api(token).get(`${base}/${id}`)).status, 200],
        ['list', (await api(token).get(`${base}?limit=5`)).status, 200],
        ['update', (await api(token).patch(`${base}/${id}`, {})).status, 200],
        ['export', (await api(token).get(`${base}/export`)).status, 200],
        ['delete', (await api(token).delete(`${base}/${id}`)).status, 204],
      ] as const;
      for (const [what, got, want] of checks) if (got !== want) failures.push(`${reg.meta.module} ${what} ${got}`);
    }
    expect(failures).toEqual([]);
    expect(ALL_REGISTERS.length).toBeGreaterThanOrEqual(58);
  });

  it('seeds the ERP snapshot into the dedicated models without rejections', async () => {
    const summary = await runSeed();
    const snap = loadSnapshot();
    expect(await Employee.countDocuments({ code: { $in: snap.employees.map((e) => e.id) } })).toBe(snap.employees.length);
    for (const reg of ALL_REGISTERS) {
      const rows = reg.meta.module === 'projects' ? snap.projects : reg.meta.module === 'tasks' ? snap.tasks : snap.registers[reg.meta.module] ?? [];
      const stored = await reg.model.countDocuments({ code: { $in: rows.map((r) => r.id) } });
      expect({ module: reg.meta.module, stored }).toEqual({ module: reg.meta.module, stored: rows.length });
    }
    const again = await runSeed();
    expect(Object.values(again.registers).every((n) => n === 0)).toBe(true);
    expect(summary.enquiries).toBeGreaterThan(0);
  });
});
