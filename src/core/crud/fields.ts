import { z, type ZodTypeAny } from 'zod';
import type { SchemaDefinition } from 'mongoose';
import { zDate, zMonth, zNumber, zText, zTime } from '../http/zod.js';

export type FieldType = 'text' | 'textarea' | 'number' | 'date' | 'time' | 'month' | 'select' | 'file' | 'email';

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  default?: unknown;
  /** Closed list -> strict enum. */
  options?: string[];
  /** Master-data list name (STAFF, SITE_SHORT, …) -> validated as text. */
  ref?: string;
  /** Encrypted at rest and masked in responses. */
  sensitive?: boolean;
  /** Person picked from employees (in these roles, or any role when omitted); the employee code is stored in `idKey` (see resolveStaff). */
  staff?: { idKey: string; roles?: string[]; allowOther?: boolean };
}

export interface RegisterMeta {
  module: string;
  path: string;
  prefix: string;
  title: string;
  dateKey?: string;
}

const blankToUndef = (v: unknown) => (v === '' || v === null ? undefined : v);

function baseType(f: FieldDef): ZodTypeAny {
  switch (f.type) {
    case 'number':
      return zNumber({ min: -1e12, max: 1e12 });
    case 'date':
      return zDate;
    case 'time':
      return zTime;
    case 'month':
      return zMonth;
    case 'email':
      return z.string().trim().toLowerCase().email().max(200);
    case 'textarea':
      return zText(5000);
    case 'file':
      return zText(500);
    case 'select':
      return f.options?.length ? z.enum(f.options as [string, ...string[]]) : zText(200);
    default:
      return zText(f.sensitive ? 64 : 300);
  }
}

/** Builds the create/update schemas for a register from its field definitions. */
export function buildZod(fields: FieldDef[], mode: 'create' | 'update') {
  const shape: Record<string, ZodTypeAny> = {};
  for (const f of fields) {
    let t = baseType(f);
    if (mode === 'create' && f.required && !f.staff) {
      if (t instanceof z.ZodString) t = t.min(1, `${f.label} is required`);
      shape[f.key] = f.default !== undefined ? z.preprocess(blankToUndef, t.default(f.default)) : t;
    } else {
      const opt = f.default !== undefined && mode === 'create' ? t.default(f.default) : t.optional();
      shape[f.key] = z.preprocess(blankToUndef, opt);
    }
  }
  return z.object(shape).strip();
}

export function buildMongoose(fields: FieldDef[]): SchemaDefinition {
  const def: SchemaDefinition = {};
  for (const f of fields) def[f.key] = { type: f.type === 'number' ? Number : String, ...(f.type === 'number' ? {} : { trim: true }) };
  return def;
}

export const INDEXABLE = ['status', 'site', 'employee', 'project', 'type', 'category'];
