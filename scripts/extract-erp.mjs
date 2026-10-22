/**
 * Reads the ERP's module configs and roles and generates:
 *   - src/modules/<group>/<name>/<name>.fields.generated.ts  (field definitions per register)
 *   - src/modules/<group>/<name>/<name>.register.ts          (only if missing — safe to customise)
 *   - src/modules/registers.generated.ts                     (index of all registers)
 *   - src/modules/rbac/rbac.generated.ts                     (modules, roles, default permissions)
 * Seed data lives only in src/seed/erp-snapshot.json; the ERP holds no data of its own.
 * Run: npm run extract:erp
 */
import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const erpSrc = resolve(root, '../erp/src');
const tmp = join(root, 'scripts', '.extract.tmp.mjs');

const entry = `
export * as business from '@/modules/configs/business.js';
export * as billing from '@/modules/configs/billing.js';
export * as accounts from '@/modules/configs/accounts.js';
export * as extra from '@/modules/configs/extra.js';
export * as hr from '@/modules/configs/hr.js';
export * as safety from '@/modules/configs/safety.js';
export * as system from '@/modules/configs/system.js';
export * as operations from '@/modules/configs/operations.js';
export * as materials from '@/modules/configs/materials.js';
export * as lookups from '@/data/lookups.js';
export * as roles from '@/permissions/roles.js';
`;

/** The ERP's master lists are empty until hydrated from the API, so dropdown sources are recognised by
 *  reference first and otherwise by the values recorded in the seed snapshot. */
const seedLookups = JSON.parse(readFileSync(join(root, 'src/seed/erp-snapshot.json'), 'utf8')).lookups;

await build({
  stdin: { contents: entry, resolveDir: erpSrc, loader: 'js' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: tmp,
  alias: { '@': erpSrc },
  logLevel: 'error',
});
const erp = await import(pathToFileURL(tmp).href + `?t=${Date.now()}`);
rmSync(tmp);

// ---------------------------------------------------------------- register catalogue
/** module key -> [group folder, name folder]. Modules not listed here are handled by hand-written modules. */
const PLACEMENT = {
  sites: ['projects', 'sites'], work_schedule: ['projects', 'workSchedule'], project_reviews: ['projects', 'projectReviews'],
  drawings: ['projects', 'drawings'], coordination: ['projects', 'coordination'],
  contractors: ['partners', 'contractors'], vendors: ['partners', 'vendors'],
  labour_register: ['operations', 'labourRegister'], manpower: ['operations', 'manpower'], equipment: ['operations', 'equipment'],
  site_operations: ['operations', 'siteOperations'], measurements: ['operations', 'measurements'], budget_cost: ['operations', 'budgetCost'],
  site_issues: ['siteChecks', 'siteIssues'], quality: ['siteChecks', 'quality'], housekeeping: ['siteChecks', 'housekeeping'],
  materials: ['materials', 'materialMaster'], inventory: ['materials', 'inventory'], material_requests: ['materials', 'materialRequests'],
  stock_reports: ['materials', 'stockReports'], purchase: ['materials', 'purchase'], receiving: ['materials', 'receiving'], wastage: ['materials', 'wastage'],
  safety_inspections: ['safety', 'inspections'], safety_toolbox: ['safety', 'toolbox'], safety_permits: ['safety', 'permits'],
  safety_ppe: ['safety', 'ppe'], safety_incidents: ['safety', 'incidents'], safety_corrective: ['safety', 'corrective'],
  safety_drills: ['safety', 'drills'], safety_docs: ['safety', 'docs'],
  client_billing: ['billing', 'clientBilling'], contractor_billing: ['billing', 'contractorBilling'], invoices: ['billing', 'invoices'],
  accounts_expenses: ['accounts', 'expenses'], accounts_tada: ['accounts', 'tada'], accounts_payments: ['accounts', 'payments'],
  accounts_bank: ['accounts', 'bank'], accounts_tax: ['accounts', 'tax'], accounts_outstanding: ['accounts', 'outstanding'],
  attendance: ['hr', 'attendance'], leave: ['hr', 'leave'], recruitment: ['hr', 'recruitment'], onboarding: ['hr', 'onboarding'],
  performance: ['hr', 'performance'], pf_esic: ['hr', 'pfEsic'], pf_compliance: ['hr', 'pfCompliance'], hr_letters: ['hr', 'letters'],
  hr_grievances: ['hr', 'grievances'], hr_engagement: ['hr', 'engagement'], hr_policies: ['hr', 'policies'],
  marketing_leads: ['marketing', 'leads'], marketing_visits: ['marketing', 'visits'], marketing_followups: ['marketing', 'followups'],
  documents: ['system', 'documents'], masters: ['system', 'masters'], holidays: ['system', 'holidays'],
};

/** Registers whose behaviour goes beyond CRUD; their .register.ts files are hand-written. */
const CUSTOM = new Set(['attendance', 'leave', 'accounts_expenses', 'accounts_tada']);

/** Options sourced from master data are validated as free text (new sites/staff must not be rejected). */
const REF_LISTS = ['STAFF', 'SITE_SHORT', 'SITE_NAMES', 'PROJECT_NAMES', 'CONTRACTORS', 'VENDORS', 'MATERIAL_NAMES', 'CLIENTS'];
const refOf = (options) => {
  for (const name of REF_LISTS) {
    if (options === erp.lookups[name]) return name;
    const known = seedLookups[name] ?? [];
    if (options.some((o) => known.includes(o))) return name;
  }
  return null;
};
const SENSITIVE = new Set(['aadhaar', 'pan', 'accountNo', 'accountNumber']);
const TYPE_MAP = { text: 'text', textarea: 'textarea', number: 'number', date: 'date', time: 'time', select: 'select', file: 'file', email: 'email', tel: 'text', month: 'month' };

const configs = Object.values({ ...erp.business, ...erp.billing, ...erp.accounts, ...erp.extra, ...erp.hr, ...erp.safety, ...erp.system, ...erp.operations, ...erp.materials })
  .filter((c) => c && typeof c === 'object' && c.module && Array.isArray(c.fields) && PLACEMENT[c.module]);

const unknownTypes = new Set();
const pascal = (s) => s[0].toUpperCase() + s.slice(1);
const q = (v) => JSON.stringify(v);

const registers = configs.map((c) => {
  const [group, name] = PLACEMENT[c.module];
  const fields = c.fields.flatMap((f) => {
    if (f.type === 'employee') {
      const person = { key: f.key, label: f.label, type: 'text', ...(f.required && !f.showIf ? { required: true } : {}), ref: 'STAFF', staff: { idKey: f.idKey, roles: f.roles, ...(f.allowOther ? { allowOther: true } : {}) } };
      return [person, { key: f.idKey, label: `${f.label} (employee)`, type: 'text' }];
    }
    const type = TYPE_MAP[f.type] || (unknownTypes.add(f.type), 'text');
    const out = { key: f.key, label: f.label, type };
    if (f.required && !f.showIf) out.required = true;
    if (f.default !== undefined) out.default = f.default;
    if (type === 'select' && Array.isArray(f.options)) {
      const ref = f.ref || refOf(f.options);
      if (ref) out.ref = ref;
      else out.options = f.options;
    }
    if (SENSITIVE.has(f.key)) out.sensitive = true;
    return out;
  });
  const dateField = fields.find((f) => f.key === 'date') || fields.find((f) => f.type === 'date');
  return {
    module: c.module, group, name, path: c.path, prefix: c.idPrefix, title: c.title,
    dateKey: dateField?.key, fields, custom: CUSTOM.has(c.module),
  };
});

const header = (src) => `// GENERATED by scripts/extract-erp.mjs from ${src} — do not edit by hand; re-run \`npm run extract:erp\`.\n`;

for (const r of registers) {
  const dir = join(root, 'src/modules', r.group, r.name);
  mkdirSync(dir, { recursive: true });
  const meta = { module: r.module, path: r.path, prefix: r.prefix, title: r.title, ...(r.dateKey ? { dateKey: r.dateKey } : {}) };
  writeFileSync(join(dir, `${r.name}.fields.generated.ts`), `${header('the ERP module config')}import type { FieldDef, RegisterMeta } from '../../../core/crud/fields.js';

export const ${r.name}Meta: RegisterMeta = ${q(meta)};

export const ${r.name}Fields: FieldDef[] = [
${r.fields.map((f) => `  ${q(f)},`).join('\n')}
];
`);
  const regFile = join(dir, `${r.name}.register.ts`);
  if (!r.custom && !existsSync(regFile)) {
    writeFileSync(regFile, `import { defineRegister } from '../../../core/crud/register.js';
import { ${r.name}Fields, ${r.name}Meta } from './${r.name}.fields.generated.js';

export const ${r.name}Register = defineRegister({ ...${r.name}Meta, fields: ${r.name}Fields });
`);
  }
}

writeFileSync(join(root, 'src/modules/registers.generated.ts'), `${header('the ERP module configs')}import type { Register } from '../core/crud/register.js';
${registers.map((r) => `import { ${r.name}Register } from './${r.group}/${r.name}/${r.name}.register.js';`).join('\n')}

export const REGISTERS: Register[] = [
${registers.map((r) => `  ${r.name}Register,`).join('\n')}
];
`);

// ---------------------------------------------------------------- RBAC
const toBool = (p) => Object.fromEntries(Object.entries(p).map(([a, v]) => [a, Boolean(v)]));
const perms = Object.fromEntries(Object.entries(erp.roles.ROLE_PERMISSIONS).map(([role, mods]) => [role, Object.fromEntries(Object.entries(mods).map(([m, p]) => [m, toBool(p)]))]));
mkdirSync(join(root, 'src/modules/rbac'), { recursive: true });
writeFileSync(join(root, 'src/modules/rbac/rbac.generated.ts'), `${header('erp/src/permissions/roles.js')}
export const ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export'] as const;
export type Action = (typeof ACTIONS)[number];
export type PermissionSet = Partial<Record<Action, boolean>>;

export const MODULES: Record<string, string> = ${JSON.stringify(erp.roles.MODULES, null, 2)};

export const ROLE_KEYS = ${q(erp.roles.ROLE_KEYS)} as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const ROLE_LABELS: Record<string, string> = ${JSON.stringify(erp.roles.ROLE_LABELS, null, 2)};

export const DEFAULT_ROLE_PERMISSIONS: Record<string, Record<string, PermissionSet>> = ${JSON.stringify(perms, null, 2)};
`);

console.log(`Generated ${registers.length} registers (${registers.filter((r) => r.custom).length} custom), RBAC for ${Object.keys(perms).length} roles.`);
if (unknownTypes.size) console.warn('Unmapped field types treated as text:', [...unknownTypes].join(', '));
const missing = Object.keys(PLACEMENT).filter((m) => !registers.some((r) => r.module === m));
if (missing.length) console.warn('Configs not found for:', missing.join(', '));
