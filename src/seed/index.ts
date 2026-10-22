/**
 * Idempotent seed: roles, employees, logins, every register's sample data, projects/tasks, CMS and enquiries,
 * all taken from the ERP snapshot (npm run extract:erp). Existing records (same code) are left untouched.
 *   npm run seed
 */
import { pathToFileURL } from 'node:url';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { connectDb, disconnectDb } from '../config/db.js';
import { closeRedis } from '../config/redis.js';
import { bumpCounterTo } from '../core/db/counter.js';
import { encryptField, blindIndex } from '../core/security/fieldCrypto.js';
import { generatePassword, hashPassword, passwordProblems } from '../core/security/password.js';
import type { Register } from '../core/crud/register.js';
import { ALL_REGISTERS } from '../modules/index.js';
import { seedRoles, SUPER_ADMIN } from '../modules/rbac/rbac.service.js';
import { User } from '../modules/users/user.model.js';
import { Employee, EMPLOYEE_SENSITIVE } from '../modules/hr/employees/employee.model.js';
import { LeaveBalance } from '../modules/hr/leave/leaveBalance.model.js';
import { leaveDays, balanceFor } from '../modules/hr/leave/leave.register.js';
import { Enquiry } from '../modules/cms/cms.model.js';
import { ensureContent } from '../modules/cms/cms.service.js';
import { loadSnapshot } from './snapshot.js';

const DOMAIN = 'paramountconstructions.co.in';
/** One demo login per role, linked to the matching employee. */
export const DEMO_USERS: Record<string, string> = {
  super_admin: `rajesh@${DOMAIN}`,
  project_coordinator: `anita@${DOMAIN}`,
  hr: `priya@${DOMAIN}`,
  accounts: `ravi@${DOMAIN}`,
  site_manager: `suresh@${DOMAIN}`,
  site_supervisor: `mahesh@${DOMAIN}`,
  safety: `sanjay@${DOMAIN}`,
  marketing: `neha@${DOMAIN}`,
  employee: `amit@${DOMAIN}`,
};

type Doc = Record<string, any>;
const numOf = (code: string) => Number(code.match(/(\d+)$/)?.[1] ?? 0);

async function bumpFor(prefix: string, codes: string[]) {
  const max = Math.max(0, ...codes.filter((c) => c.startsWith(`${prefix}-`)).map(numOf));
  if (max) await bumpCounterTo(prefix, max);
}

async function seedEmployees() {
  const { employees } = loadSnapshot();
  let added = 0;
  for (const raw of employees) {
    if (await Employee.exists({ code: raw.id })) continue;
    const { id, ...rest } = raw;
    const doc: Doc = { ...rest, code: id };
    if (typeof doc.aadhaar === 'string') doc.aadhaar = doc.aadhaar.replace(/\s/g, '');
    if (doc.aadhaar) doc.aadhaarIdx = blindIndex(doc.aadhaar);
    for (const k of EMPLOYEE_SENSITIVE) if (doc[k]) doc[k] = encryptField(String(doc[k]));
    try {
      await Employee.create(doc);
      added += 1;
    } catch (err) {
      logger.warn({ err, code: id }, 'Employee skipped');
    }
  }
  await bumpFor('E', employees.map((e) => e.id));
  return added;
}

async function upsertUser(role: string, email: string, password: string) {
  const existing = await User.findOne({ email });
  if (existing) return null;
  const emp = await Employee.findOne({ email, deletedAt: null }).lean();
  const code = emp ? `U-${emp.code.replace(/^E-/, '')}` : `U-${role}`;
  await User.create({
    code, email, name: emp?.name ?? 'Administrator', role, employeeId: emp?.code, employeeName: emp?.name,
    sites: emp && ['site_manager', 'site_supervisor', 'safety'].includes(role) && emp.site ? [emp.site] : [],
    passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: true,
  });
  if (emp) await Employee.updateOne({ _id: emp._id }, { $set: { userId: code } });
  return code;
}

async function seedUsers() {
  const created: string[] = [];
  const adminEmail = env.SEED_ADMIN_EMAIL || DEMO_USERS.super_admin;
  let adminPassword = env.SEED_ADMIN_PASSWORD;
  if (!adminPassword || passwordProblems(adminPassword, adminEmail).length) {
    adminPassword = generatePassword();
    if (!(await User.exists({ email: adminEmail }))) logger.warn(`SEED_ADMIN_PASSWORD missing/weak — generated one-time password for ${adminEmail}: ${adminPassword}`);
  }
  if (await upsertUser(SUPER_ADMIN, adminEmail, adminPassword)) created.push(adminEmail);

  const demo = env.SEED_DEMO_PASSWORD;
  if (!demo) {
    logger.info('SEED_DEMO_PASSWORD not set — demo role logins skipped');
    return created;
  }
  if (passwordProblems(demo, '').length) throw new Error('SEED_DEMO_PASSWORD does not meet the password policy');
  for (const [role, email] of Object.entries(DEMO_USERS)) {
    if (role === SUPER_ADMIN) continue;
    if (await upsertUser(role, email, demo)) created.push(email);
  }
  return created;
}

async function seedRegister(reg: Register, rows: Doc[]) {
  if (!rows?.length) return 0;
  const existing = new Set((await reg.model.find({ code: { $in: rows.map((r) => r.id) } }, { code: 1 }).lean<Doc[]>()).map((d) => d.code));
  const sensitive = reg.fields.filter((f) => f.sensitive).map((f) => f.key);
  const docs = rows
    .filter((r) => r.id && !existing.has(r.id))
    .map(({ id, ...r }) => {
      const d: Doc = { ...reg.toStore({ ...r }), code: id, createdBy: 'seed' };
      for (const k of sensitive) if (d[k]) d[k] = encryptField(String(d[k]));
      return d;
    });
  if (docs.length) await reg.model.insertMany(docs, { ordered: false }).catch((err) => logger.warn({ err: err.message, module: reg.meta.module }, 'Some rows skipped'));
  await bumpFor(reg.meta.prefix, rows.map((r) => r.id));
  return docs.length;
}

async function seedLeaveBalances() {
  const leave = ALL_REGISTERS.find((r) => r.meta.module === 'leave');
  if (!leave || (await LeaveBalance.estimatedDocumentCount()) > 0) return;
  const approved = await leave.model.find({ status: 'Approved', deletedAt: null }).lean<Doc[]>();
  for (const l of approved) {
    if (!l.from || !l.to || !['CL', 'SL'].includes(l.type)) continue;
    const year = Number(l.from.slice(0, 4));
    await balanceFor(l.employee, year);
    await LeaveBalance.updateOne({ employee: l.employee, year }, { $inc: { [`${l.type}.used`]: leaveDays(l.from, l.to).length } });
  }
}

async function seedEnquiries() {
  const { enquiries } = loadSnapshot();
  let added = 0;
  for (const { id, ...e } of enquiries) {
    if (await Enquiry.exists({ code: id })) continue;
    await Enquiry.create({ ...e, code: id });
    added += 1;
  }
  await bumpFor('ENQ', enquiries.map((e) => e.id));
  return added;
}

/** Seeds into the current mongoose connection. */
export async function runSeed() {
  const snap = loadSnapshot();
  await seedRoles();
  const employees = await seedEmployees();
  const users = await seedUsers();

  const dataFor: Record<string, Doc[]> = { ...snap.registers, projects: snap.projects, tasks: snap.tasks };
  const counts: Record<string, number> = {};
  for (const reg of ALL_REGISTERS) counts[reg.meta.module] = await seedRegister(reg, dataFor[reg.meta.module] ?? []);
  await seedLeaveBalances();
  await ensureContent();
  const enquiries = await seedEnquiries();

  const summary = { employees, users, enquiries, registers: counts };
  logger.info({ ...summary, registers: Object.values(counts).reduce((a, b) => a + b, 0) }, 'Seed complete');
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  connectDb()
    .then(runSeed)
    .catch((err) => {
      logger.fatal({ err }, 'Seed failed');
      process.exitCode = 1;
    })
    .finally(async () => {
      await Promise.allSettled([disconnectDb(), closeRedis()]);
    });
}
