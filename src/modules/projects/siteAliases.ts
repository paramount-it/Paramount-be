import { cached } from '../../core/cache/cache.js';
import { registry } from '../../core/crud/register.js';
import { HEAD_OFFICE } from '../lookups/lookups.routes.js';

/**
 * The ERP names one site several ways: employees carry the project name, registers the short site
 * name ("Max Hospital Site"), the Sites register its own names, projects an address. Site scoping
 * must treat all of them as the same place.
 */
const ERP_SHORT_NAMES: Record<string, string> = {
  'Max Super Speciality Fit-out': 'Max Hospital Site',
  'Noida One Corporate HQ': 'Noida One HQ',
  'Lemon Tree Hotel Interiors': 'Lemon Tree Site',
  'IGI Terminal Lounge Works': 'IGI Lounge Site',
  'Delhi Public School Block C': 'DPS Block C',
};

type Doc = Record<string, any>;

async function loadGroups(): Promise<string[][]> {
  const [projects, sites] = await Promise.all([
    registry.get('projects')?.model.find({ deletedAt: null }, { _id: 0, name: 1, site: 1 }).lean<Doc[]>() ?? [],
    registry.get('sites')?.model.find({ deletedAt: null }, { _id: 0, name: 1, project: 1 }).lean<Doc[]>() ?? [],
  ]);
  const groups = (projects as Doc[]).map((p) => [
    p.name, p.site, ERP_SHORT_NAMES[p.name],
    ...(sites as Doc[]).filter((s) => s.project === p.name && !String(s.name).startsWith('Head Office')).map((s) => s.name),
  ].filter((v): v is string => typeof v === 'string' && v.length > 0));
  groups.push([HEAD_OFFICE, 'Head Office']);
  return groups;
}

type StaffSites = Record<string, { projects: string[]; sites: string[] }>;

/** Employee code → the projects (manager/coordinator) and sites (manager/supervisor) they are named on. */
async function loadStaffSites(): Promise<StaffSites> {
  const [projects, sites] = await Promise.all([
    registry.get('projects')?.model.find({ deletedAt: null }, { _id: 0, name: 1, managerId: 1, coordinatorId: 1 }).lean<Doc[]>() ?? [],
    registry.get('sites')?.model.find({ deletedAt: null }, { _id: 0, name: 1, managerId: 1, supervisorId: 1 }).lean<Doc[]>() ?? [],
  ]);
  const out: StaffSites = {};
  const add = (rows: Doc[], kind: 'projects' | 'sites') => {
    for (const r of rows) {
      for (const id of [r.managerId, r.supervisorId, r.coordinatorId]) {
        if (typeof id === 'string' && id && typeof r.name === 'string') (out[id] ??= { projects: [], sites: [] })[kind].push(r.name);
      }
    }
  };
  add(projects as Doc[], 'projects');
  add(sites as Doc[], 'sites');
  return out;
}

/**
 * A user's scope. `sites`: everything on their account or that they're named on, with every alias, for
 * records. `blocks`: Sites-register rows only, i.e. all blocks of their account/named projects plus the
 * individual blocks they're named on.
 */
export async function assignedSites(account: string[], employeeId?: string): Promise<{ sites: string[]; blocks: string[] }> {
  const named = employeeId ? (await cached('site-staff:v2', 300, loadStaffSites, ['lookups']))[employeeId] : undefined;
  const wholeProjects = await expandSites([...new Set([...account, ...(named?.projects ?? [])])]);
  return {
    sites: await expandSites([...new Set([...wholeProjects, ...(named?.sites ?? [])])]),
    blocks: [...new Set([...wholeProjects, ...(named?.sites ?? [])])],
  };
}

/** Every name the given sites are known by (input names are always kept). */
export async function expandSites(sites: string[]): Promise<string[]> {
  if (!sites.length) return sites;
  const groups = await cached('site-aliases:v1', 300, loadGroups, ['lookups']);
  const out = new Set(sites);
  for (const g of groups) if (g.some((n) => out.has(n))) g.forEach((n) => out.add(n));
  return [...out];
}
