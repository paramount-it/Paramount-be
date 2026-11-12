import { Router } from 'express';
import { cached } from '../../core/cache/cache.js';
import { registry } from '../../core/crud/register.js';
import { ok } from '../../core/http/respond.js';
import type { AuthUser } from '../auth/auth.types.js';
import { Employee } from '../hr/employees/employee.model.js';
import { SITE_SCOPED_ROLES, SUPER_ADMIN } from '../rbac/rbac.service.js';

export const HEAD_OFFICE = 'Head Office — Krishna Nagar';

async function distinct(module: string, key: string, filter: Record<string, unknown> = {}) {
  const reg = registry.get(module);
  if (!reg) return [];
  const values = (await reg.model.distinct(key, { deletedAt: null, ...filter })) as unknown[];
  return values.filter((v): v is string => typeof v === 'string' && v.length > 0).sort((a, b) => a.localeCompare(b));
}

/** Dropdown lists for ERP forms, built from live master data. */
export async function loadLookups() {
  const [staff, projects, clients, sites, contractors, vendors, materials, masters, holidays] = await Promise.all([
    Employee.find({ deletedAt: null, status: { $nin: ['Inactive', 'Resigned', 'Terminated'] } }, { _id: 0, code: 1, name: 1, site: 1, role: 1 }).sort({ name: 1 }).lean(),
    registry.get('projects')?.model.find({ deletedAt: null }, { _id: 0, code: 1, name: 1, site: 1, status: 1 }).sort({ name: 1 }).lean() ?? [],
    distinct('projects', 'client'),
    registry.get('sites')?.model.find({ deletedAt: null }, { _id: 0, name: 1, project: 1, location: 1, status: 1 }).sort({ name: 1 }).lean() ?? [],
    distinct('contractors', 'name'),
    distinct('vendors', 'name'),
    registry.get('materials')?.model.find({ deletedAt: null }, { _id: 0, name: 1, unit: 1, rate: 1, category: 1, status: 1 }).sort({ name: 1 }).lean() ?? [],
    registry.get('masters')?.model.find({ deletedAt: null }).lean() ?? [],
    registry.get('holidays')?.model.find({ deletedAt: null, status: { $ne: 'Inactive' } }, { _id: 0, date: 1, name: 1 }).sort({ date: 1 }).lean() ?? [],
  ]);
  const projectNames = (projects as Array<{ name: string }>).map((p) => p.name);
  const materialRows = (materials as Array<{ name?: string; unit?: string; rate?: number; category?: string; status?: string }>).filter((m) => m.name);
  const siteRows = (sites as Array<{ name?: string; project?: string; location?: string; status?: string }>).filter((s) => s.name);
  const siteShort = [...new Set(siteRows.map((s) => s.name!))];
  return {
    STAFF: staff.map((e) => e.name),
    employees: staff.map((e) => ({ id: e.code, name: e.name, site: e.site, role: e.role })),
    PROJECT_NAMES: projectNames,
    projects: (projects as Array<Record<string, unknown>>).map(({ code, ...p }) => ({ id: code, ...p })),
    SITE_NAMES: [HEAD_OFFICE, ...projectNames],
    SITE_SHORT: siteShort,
    sites: siteRows.map(({ name, project, location, status }) => ({ name, project, location, status })),
    CLIENTS: clients,
    CONTRACTORS: contractors,
    VENDORS: vendors,
    MATERIAL_NAMES: [...new Set(materialRows.map((m) => m.name!))],
    materials: materialRows.map(({ name, unit, rate, category, status }) => ({ name, unit, rate, category, status })),
    HOLIDAYS: Object.fromEntries((holidays as Array<{ date?: string; name?: string }>)
      .filter((h) => h.date && h.name)
      .map((h) => [h.date, h.name])),
    masters: (masters as Array<Record<string, unknown>>).map(({ _id, __v, deletedAt, code, ...m }) => {
      void _id; void __v; void deletedAt;
      return { id: code, ...m };
    }),
  };
}

type Lookups = Awaited<ReturnType<typeof loadLookups>>;

/**
 * Site dropdowns for one user: completed sites and projects are hidden for everyone, and site-scoped
 * roles only get their own sites. Edit forms still show a record's existing value.
 */
export function lookupsFor(data: Lookups, user?: AuthUser): Lookups {
  const projects = data.projects as Array<{ name?: string; site?: string; status?: string }>;
  const closed = new Set<string>();
  for (const p of projects) if (p.status === 'Completed') [p.name, p.site].forEach((n) => n && closed.add(n));
  for (const s of data.sites) if (s.status === 'Completed' || (s.project && closed.has(s.project))) closed.add(s.name!);

  const scoped = !!user && user.role !== SUPER_ADMIN && SITE_SCOPED_ROLES.has(user.role) && user.sites.length > 0;
  const mine = new Set(user?.sites ?? []);
  const show = (n: string) => !closed.has(n) && (!scoped || mine.has(n));

  return {
    ...data,
    PROJECT_NAMES: data.PROJECT_NAMES.filter(show),
    SITE_NAMES: data.SITE_NAMES.filter((n) => (n === HEAD_OFFICE && !scoped) || show(n)),
    SITE_SHORT: data.SITE_SHORT.filter(show),
    ...(scoped ? {
      projects: data.projects.filter((p) => mine.has(String((p as { name?: unknown }).name))),
      sites: data.sites.filter((s) => mine.has(s.name!)),
    } : {}),
  };
}

export const lookupsRouter = Router();

lookupsRouter.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-cache');
  ok(res, lookupsFor(await cached('lookups:v6', 300, loadLookups, ['lookups']), req.user));
});
