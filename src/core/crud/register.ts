import mongoose, { type ClientSession, type Model } from 'mongoose';
import { Router, type Request } from 'express';
import { z, type ZodRawShape, type ZodTypeAny } from 'zod';
import { ApiError } from '../http/ApiError.js';
import { created, noContent, ok, pageMeta } from '../http/respond.js';
import { escapeRegex, listQuery, zCode } from '../http/zod.js';
import { validate } from '../middleware/validate.js';
import { authorize } from '../middleware/auth.js';
import { basePlugin } from '../db/basePlugin.js';
import { nextCode } from '../db/counter.js';
import { decryptField, encryptField, maskTail } from '../security/fieldCrypto.js';
import { bus } from '../events.js';
import { toCsv } from './csv.js';
import { buildMongoose, buildZod, INDEXABLE, type FieldDef, type RegisterMeta } from './fields.js';
import { can, SITE_SCOPED_ROLES, SUPER_ADMIN } from '../../modules/rbac/rbac.service.js';
import { recordAudit } from '../../modules/audit/audit.service.js';
import type { AuthUser } from '../../modules/auth/auth.types.js';

/** Statuses that represent a decision; only users with `approve` on the module may set them. */
export const DECISION_STATUSES = ['Approved', 'Rejected', 'Verified', 'Paid', 'Closed', 'Certified'];

export interface Ctx {
  user?: AuthUser;
  ip?: string;
  requestId?: string;
  session?: ClientSession;
  /** Internal callers (payroll settlement, seeding) skip scoping and the decision-permission check. */
  system?: boolean;
  source?: string;
}

export const ctxOf = (req: Request): Ctx => ({ user: req.user, ip: req.ip, requestId: String(req.id) });

type Doc = Record<string, any>;

export interface RegisterHooks {
  beforeCreate?: (data: Doc, ctx: Ctx) => Promise<Doc | void> | Doc | void;
  beforeUpdate?: (existing: Doc, patch: Doc, ctx: Ctx) => Promise<Doc | void> | Doc | void;
  afterWrite?: (after: Doc, before: Doc | null, ctx: Ctx) => Promise<void> | void;
  beforeDelete?: (existing: Doc, ctx: Ctx) => Promise<void> | void;
  afterDelete?: (deleted: Doc, ctx: Ctx) => Promise<void> | void;
}

export interface RegisterOptions extends RegisterMeta {
  fields: FieldDef[];
  /** Additional zod keys + mongoose paths not present in the ERP form (e.g. settlement info). */
  extraFields?: { zod?: ZodRawShape; mongoose?: mongoose.SchemaDefinition; readOnly?: string[] };
  /** Field holding the employee name; users without edit/approve rights only see and create their own rows. */
  ownerField?: string;
  /** Field naming the row's site when there is no `site` field (defaults to `project`); site-scoped roles only see their own. An explicit field matches the user's `blocks`. */
  siteField?: string;
  /** Text fields searched by ?q= (defaults to all text/select fields). */
  searchKeys?: string[];
  hooks?: RegisterHooks;
  /** Adds derived, read-only values to every API representation. */
  decorate?: (d: Doc) => Doc;
  /** Extra routes registered before the CRUD routes. */
  extend?: (router: Router, reg: Register) => void;
  collection?: string;
  indexes?: Array<Record<string, 1 | -1>>;
}

export interface Register {
  meta: RegisterMeta;
  fields: FieldDef[];
  model: Model<any>;
  createSchema: ZodTypeAny;
  updateSchema: ZodTypeAny;
  statusOptions: string[];
  ownerField?: string;
  service: ReturnType<typeof createService>;
  /** Renames form fields that collide with system paths (e.g. a drawing's own "code") to their stored names. */
  toStore: (d: Doc) => Doc;
  router: () => Router;
}

const snake = (s: string) => s.replace(/[^a-z0-9]+/gi, '_').toLowerCase();

const RESERVED = new Set(['code', 'id', '_id', 'createdBy', 'updatedBy', 'deletedAt', 'createdAt', 'updatedAt']);
function aliasing(fields: FieldDef[]) {
  const alias = new Map(fields.filter((f) => RESERVED.has(f.key)).map((f) => [f.key, `field_${f.key}`]));
  return {
    sk: (k: string) => alias.get(k) ?? k,
    toStore: (d: Doc) => {
      for (const [k, s] of alias) if (k in d) {
        d[s] = d[k];
        delete d[k];
      }
      return d;
    },
    fromStore: (d: Doc) => {
      for (const [k, s] of alias) if (s in d) {
        d[k] = d[s];
        delete d[s];
      }
      return d;
    },
  };
}

function createService(opts: RegisterOptions, model: Model<any>, statusOptions: string[]) {
  const { sk, toStore, fromStore } = aliasing(opts.fields);
  const sensitive = opts.fields.filter((f) => f.sensitive).map((f) => f.key);
  const filterable = opts.fields.filter((f) => f.type === 'select' || INDEXABLE.includes(f.key)).map((f) => f.key);
  const searchKeys = (opts.searchKeys ?? opts.fields.filter((f) => ['text', 'textarea', 'select'].includes(f.type) && !f.sensitive).map((f) => f.key)).map(sk);
  const sortable = new Set(['createdAt', 'updatedAt', 'code', ...opts.fields.map((f) => f.key)]);
  const hasSite = opts.fields.some((f) => f.key === 'site');
  /** Where a register without a `site` field records its site: an explicit field, else its project. */
  const altSiteKey = hasSite ? undefined : opts.siteField ?? (opts.fields.some((f) => f.key === 'project') ? 'project' : undefined);
  const siteScoped = (u?: AuthUser): u is AuthUser => !!u && u.role !== SUPER_ADMIN && SITE_SCOPED_ROLES.has(u.role) && u.sites.length > 0;
  const { module, title } = opts;

  const encrypt = (d: Doc) => {
    for (const k of sensitive) if (typeof d[k] === 'string' && d[k]) d[k] = encryptField(d[k]);
    return d;
  };
  /** API output: sensitive values masked unless the caller can edit the module. */
  const present = (d: Doc | null, reveal = false): Doc | null => {
    if (!d) return null;
    const { _id, __v, code, deletedAt, ...rest } = d;
    void _id; void __v; void deletedAt;
    fromStore(rest);
    for (const k of sensitive) {
      if (!rest[k]) continue;
      const plain = decryptField(rest[k]);
      rest[k] = reveal ? plain : maskTail(plain, 4, 'XXXX-');
    }
    const out = { id: code, ...rest };
    return opts.decorate ? opts.decorate(out) : out;
  };

  const ownerIdKey = opts.fields.find((f) => f.key === opts.ownerField)?.staff?.idKey;

  async function ownOnly(user?: AuthUser) {
    if (!opts.ownerField || !user) return false;
    return !(await can(user, module, 'edit')) && !(await can(user, module, 'approve'));
  }

  async function scope(ctx: Ctx): Promise<Doc> {
    const f: Doc = { deletedAt: null };
    const u = ctx.user;
    if (!u || ctx.system) return f;
    if (siteScoped(u)) {
      if (hasSite) f.site = { $in: u.sites };
      else if (altSiteKey) f.$and = [{ [sk(altSiteKey)]: { $in: opts.siteField ? u.blocks ?? u.sites : u.sites } }];
    }
    if (await ownOnly(u)) f[opts.ownerField!] = u.employeeName ?? '__none__';
    return f;
  }

  async function findOne(id: string, ctx: Ctx) {
    const doc = await model.findOne({ ...(await scope(ctx)), code: id }).session(ctx.session ?? null).lean<Doc>();
    if (!doc) throw ApiError.notFound(`${title} record ${id} not found`);
    return doc;
  }

  async function checkDecision(before: Doc | null, after: Doc, ctx: Ctx) {
    if (ctx.system || !statusOptions.length) return;
    const next = after.status;
    if (next && next !== before?.status && DECISION_STATUSES.includes(next) && !(await can(ctx.user, module, 'approve'))) {
      throw ApiError.forbidden(`Only approvers can mark ${title} records as ${next}`);
    }
  }

  const listFilter = async (q: Doc, ctx: Ctx) => {
    const f = await scope(ctx);
    for (const k of filterable) {
      const v = q[k];
      if (typeof v !== 'string' || !v) continue;
      if (k === opts.ownerField && f[k]) continue;
      if (k === 'site' && f.site?.$in) {
        f.site = (f.site.$in as string[]).includes(v) ? v : '__none__';
        continue;
      }
      f[sk(k)] = v;
    }
    if (opts.dateKey && (q.from || q.to)) f[opts.dateKey] = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
    if (q.q && searchKeys.length) f.$or = [{ code: { $regex: escapeRegex(q.q), $options: 'i' } }, ...searchKeys.map((k) => ({ [k]: { $regex: escapeRegex(q.q), $options: 'i' } }))];
    return f;
  };

  const sortOf = (s?: string) => {
    const key = s?.replace(/^-/, '');
    if (key && sortable.has(key)) return { [key === 'id' ? 'code' : key]: s!.startsWith('-') ? -1 : 1, _id: -1 } as Record<string, 1 | -1>;
    // Only an entry date ("date") orders a log; start/due/joining dates would bury new rows that leave them blank or old.
    return opts.dateKey === 'date'
      ? { date: -1 as const, createdAt: -1 as const, _id: -1 as const }
      : { createdAt: -1 as const, _id: -1 as const };
  };

  return {
    filterable,
    present,
    scope,
    async list(q: Doc & { page: number; limit: number; sort?: string }, ctx: Ctx) {
      const filter = await listFilter(q, ctx);
      const reveal = await can(ctx.user, module, 'edit');
      const [items, total] = await Promise.all([
        model.find(filter).sort(sortOf(q.sort)).skip((q.page - 1) * q.limit).limit(q.limit).lean<Doc[]>(),
        model.countDocuments(filter),
      ]);
      return { items: items.map((d) => present(d, reveal)!), total };
    },

    async get(id: string, ctx: Ctx) {
      return present(await findOne(id, ctx), await can(ctx.user, module, 'edit'));
    },

    async getRaw(id: string, ctx: Ctx) {
      return findOne(id, ctx);
    },

    async create(input: Doc, ctx: Ctx) {
      let data: Doc = { ...input };
      if (await ownOnly(ctx.user)) {
        data[opts.ownerField!] = ctx.user!.employeeName;
        if (ownerIdKey) delete data[ownerIdKey];
      }
      const siteValue = hasSite ? data.site : altSiteKey === 'project' ? data.project : undefined;
      if (!ctx.system && siteScoped(ctx.user) && siteValue && !ctx.user.sites.includes(siteValue)) {
        throw ApiError.forbidden('You can only add records for your assigned sites');
      }
      await checkDecision(null, data, ctx);
      data = toStore((await opts.hooks?.beforeCreate?.(data, ctx)) ?? data);
      data.code = ctx.system && typeof input.id === 'string' ? input.id : await nextCode(opts.prefix, ctx.session);
      data.createdBy = ctx.user?.id;
      data.updatedBy = ctx.user?.id;
      const [doc] = await model.create([encrypt(data)], { session: ctx.session });
      const out = doc.toObject();
      await opts.hooks?.afterWrite?.(out, null, ctx);
      await recordAudit({ user: ctx.user, module, action: `Created ${title}`, entity: out.code, after: out, ip: ctx.ip, requestId: ctx.requestId });
      bus.emit('record.created', { module, title, record: present(out, true)!, user: ctx.user, source: ctx.source });
      return present(out, true)!;
    },

    async update(id: string, input: Doc, ctx: Ctx) {
      const before = await findOne(id, ctx);
      let patch: Doc = { ...input };
      for (const k of opts.extraFields?.readOnly ?? []) if (!ctx.system) delete patch[k];
      if (opts.ownerField && (await ownOnly(ctx.user))) {
        delete patch[opts.ownerField];
        if (ownerIdKey) delete patch[ownerIdKey];
      }
      await checkDecision(before, { ...before, ...patch }, ctx);
      patch = toStore((await opts.hooks?.beforeUpdate?.(before, patch, ctx)) ?? patch);
      patch.updatedBy = ctx.user?.id;
      const after = await model
        .findOneAndUpdate({ _id: before._id, deletedAt: null }, { $set: encrypt(patch) }, { new: true, runValidators: true, session: ctx.session })
        .lean<Doc>();
      if (!after) throw ApiError.notFound();
      await opts.hooks?.afterWrite?.(after, before, ctx);
      await recordAudit({ user: ctx.user, module, action: `Updated ${title}`, entity: id, before, after, ip: ctx.ip, requestId: ctx.requestId });
      bus.emit('record.updated', { module, title, record: present(after, true)!, before: present(before, true), user: ctx.user, source: ctx.source });
      return present(after, true)!;
    },

    async remove(id: string, ctx: Ctx) {
      const before = await findOne(id, ctx);
      await opts.hooks?.beforeDelete?.(before, ctx);
      await model.updateOne({ _id: before._id }, { $set: { deletedAt: new Date(), updatedBy: ctx.user?.id } }, { session: ctx.session });
      await opts.hooks?.afterDelete?.(before, ctx);
      await recordAudit({ user: ctx.user, module, action: `Deleted ${title}`, entity: id, before, ip: ctx.ip, requestId: ctx.requestId });
      bus.emit('record.deleted', { module, title, record: present(before, true)!, user: ctx.user });
    },

    async exportRows(q: Doc, ctx: Ctx) {
      const filter = await listFilter(q, ctx);
      const rows = await model.find(filter).sort(sortOf(q.sort)).limit(5000).lean<Doc[]>();
      const reveal = await can(ctx.user, module, 'edit');
      return toCsv(rows.map((d) => present(d, reveal)!), ['id', ...opts.fields.filter((f) => f.type !== 'file').map((f) => f.key)], {
        id: 'ID', ...Object.fromEntries(opts.fields.map((f) => [f.key, f.label])),
      });
    },
  };
}

export function defineRegister(opts: RegisterOptions): Register {
  const { sk, toStore } = aliasing(opts.fields);
  const def = { ...buildMongoose(opts.fields.map((f) => ({ ...f, key: sk(f.key) }))), ...(opts.extraFields?.mongoose ?? {}) };
  const schema = new mongoose.Schema(def, { minimize: false });
  schema.plugin(basePlugin);
  for (const f of opts.fields) if (INDEXABLE.includes(f.key) || f.key === opts.dateKey) schema.index({ [f.key]: 1, deletedAt: 1 });
  for (const idx of opts.indexes ?? []) schema.index(idx);
  const modelName = `R_${snake(opts.module)}`;
  const model = (mongoose.models[modelName] as Model<any>) ?? mongoose.model(modelName, schema, opts.collection ?? snake(opts.module));

  const extra = opts.extraFields?.zod ?? {};
  const readOnly = new Set(opts.extraFields?.readOnly ?? []);
  const writableExtra = Object.fromEntries(Object.entries(extra).filter(([k]) => !readOnly.has(k)));
  const createSchema = buildZod(opts.fields, 'create').extend(writableExtra);
  const updateSchema = buildZod(opts.fields, 'update').extend(Object.fromEntries(Object.entries(writableExtra).map(([k, v]) => [k, (v as ZodTypeAny).optional()])));
  const statusOptions = opts.fields.find((f) => f.key === 'status')?.options ?? [];
  const service = createService(opts, model, statusOptions);

  const reg: Register = {
    meta: { module: opts.module, path: opts.path, prefix: opts.prefix, title: opts.title, dateKey: opts.dateKey },
    fields: opts.fields,
    model,
    createSchema,
    updateSchema,
    statusOptions,
    ownerField: opts.ownerField,
    service,
    toStore,
    router: () => {
      const r = Router();
      const m = opts.module;
      const idParam = z.object({ id: zCode });
      const filterShape = Object.fromEntries(service.filterable.map((k) => [k, z.string().max(200).optional()]));
      const listSchema = listQuery.extend(filterShape);
      opts.extend?.(r, reg);
      r.get('/', authorize(m, 'view'), validate({ query: listSchema }), async (req, res) => {
        const q = req.valid.query;
        const { items, total } = await service.list(q, ctxOf(req));
        ok(res, items, pageMeta(q.page, q.limit, total));
      });
      r.get('/export', authorize(m, 'export'), validate({ query: listSchema.omit({ page: true, limit: true }) }), async (req, res) => {
        const csv = await service.exportRows(req.valid.query, ctxOf(req));
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${snake(opts.title)}.csv"`);
        res.send(csv);
      });
      r.get('/:id', authorize(m, 'view'), validate({ params: idParam }), async (req, res) => {
        ok(res, await service.get(req.valid.params.id, ctxOf(req)));
      });
      r.post('/', authorize(m, 'create'), validate({ body: createSchema }), async (req, res) => {
        created(res, await service.create(req.body, ctxOf(req)));
      });
      r.patch('/:id', authorize(m, 'edit'), validate({ params: idParam, body: updateSchema }), async (req, res) => {
        ok(res, await service.update(req.valid.params.id, req.body, ctxOf(req)));
      });
      r.delete('/:id', authorize(m, 'delete'), validate({ params: idParam }), async (req, res) => {
        await service.remove(req.valid.params.id, ctxOf(req));
        noContent(res);
      });
      return r;
    },
  };
  registry.set(opts.module, reg);
  return reg;
}

/** Every register by module key — used by approvals, dashboards and seeding. */
export const registry = new Map<string, Register>();
