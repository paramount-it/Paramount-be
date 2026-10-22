import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Data extracted from the ERP by scripts/extract-erp.mjs (lookups, mock records, CMS defaults). */
export interface ErpSnapshot {
  lookups: Record<string, unknown>;
  projects: Record<string, any>[];
  employees: Record<string, any>[];
  tasks: Record<string, any>[];
  approvals: Record<string, any>[];
  cms: Record<string, any>;
  enquiries: Record<string, any>[];
  enquiryStatuses: string[];
  registers: Record<string, Record<string, any>[]>;
}

let snapshot: ErpSnapshot | null = null;

export function loadSnapshot(): ErpSnapshot {
  snapshot ??= JSON.parse(readFileSync(resolve(process.cwd(), 'src/seed/erp-snapshot.json'), 'utf8')) as ErpSnapshot;
  return snapshot;
}
