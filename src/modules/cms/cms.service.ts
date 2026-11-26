import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Response } from 'express';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../../core/http/ApiError.js';
import { cached, invalidateTags } from '../../core/cache/cache.js';
import { escapeRegex } from '../../core/http/zod.js';
import { nextCode } from '../../core/db/counter.js';
import type { Ctx } from '../../core/crud/register.js';
import { recordAudit } from '../audit/audit.service.js';
import { notify } from '../notifications/notification.service.js';
import { loadSnapshot } from '../../seed/snapshot.js';
import { nowIst } from '../hr/time.js';
import { leadsRegister } from '../marketing/leads/leads.register.js';
import { CMS_SECTIONS, ContentVersion, Enquiry, SiteContent } from './cms.model.js';

const PROFILE_PDF_NAME = 'Paramount_Corporate_Profile.pdf';
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Resolves the on-disk company profile PDF (env override → backend assets → website build output). */
export function resolveCompanyProfilePdf(): string | null {
  const candidates = [
    env.COMPANY_PROFILE_PDF || '',
    path.join(backendRoot, 'assets', 'company-profile', PROFILE_PDF_NAME),
    path.join(backendRoot, '..', 'website', 'company-profile', PROFILE_PDF_NAME),
  ]
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (path.isAbsolute(p) ? p : path.resolve(backendRoot, p)));

  for (const file of candidates) {
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

/** Streams the latest corporate profile PDF as an attachment. */
export function streamCompanyProfile(res: Response): void {
  const file = resolveCompanyProfilePdf();
  if (!file) {
    throw ApiError.notFound('Company profile PDF is not available yet. Generate it with pnpm run build:profile in the website folder.');
  }
  const { size, mtime } = statSync(file);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(size));
  res.setHeader('Last-Modified', mtime.toUTCString());
  res.setHeader('Content-Disposition', `attachment; filename="${PROFILE_PDF_NAME}"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  createReadStream(file).pipe(res);
}

type Content = Record<string, unknown>;
const HISTORY_LIMIT = 50;
export const PUBLIC_TAG = 'public-content';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
export const changedSections = (a: Content, b: Content) => Object.keys(CMS_SECTIONS).filter((k) => JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k]));

/** Rejects script URLs and oversized strings anywhere in the content tree. */
export function assertSafeContent(v: unknown, path = 'content', depth = 0): void {
  if (depth > 12) throw ApiError.validation([{ path, message: 'Content is nested too deeply' }]);
  if (typeof v === 'string') {
    if (v.length > 200_000) throw ApiError.validation([{ path, message: 'Text is too long' }]);
    if (/^\s*(javascript|vbscript|data:text\/html)/i.test(v)) throw ApiError.validation([{ path, message: 'Unsafe URL' }]);
    return;
  }
  if (Array.isArray(v)) {
    if (v.length > 500) throw ApiError.validation([{ path, message: 'Too many items' }]);
    v.forEach((x, i) => assertSafeContent(x, `${path}.${i}`, depth + 1));
    return;
  }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) assertSafeContent(x, `${path}.${k}`, depth + 1);
}

export async function ensureContent() {
  const doc = await SiteContent.findById('main');
  if (doc) return doc;
  const defaults = clone(loadSnapshot().cms);
  try {
    return await SiteContent.create({ _id: 'main', draft: defaults, published: defaults, version: 1, publishedAt: new Date() });
  } catch {
    return (await SiteContent.findById('main'))!;
  }
}

export async function getCms() {
  const doc = await ensureContent();
  const o = doc.toObject();
  return {
    draft: o.draft, published: o.published, version: o.version, rev: o.rev,
    draftSavedAt: o.draftSavedAt, draftSavedBy: o.draftSavedBy, publishedAt: o.publishedAt, publishedBy: o.publishedBy,
    unpublished: changedSections(o.draft, o.published),
  };
}

export async function saveDraft(content: Content, rev: number | undefined, ctx: Ctx) {
  assertSafeContent(content);
  const doc = await ensureContent();
  if (rev !== undefined && rev !== doc.get('rev')) throw ApiError.conflict('Someone else saved the website content meanwhile — reload and try again');
  const merged = { ...doc.draft, ...content };
  const sections = changedSections(doc.draft, merged);
  if (!sections.length) return getCms();
  doc.draft = merged;
  doc.draftSavedAt = new Date();
  doc.draftSavedBy = ctx.user?.name;
  doc.markModified('draft');
  await doc.save();
  await recordAudit({ user: ctx.user, module: 'website', action: 'Saved website draft', entity: 'site_content', detail: sections.map((s) => CMS_SECTIONS[s]).join(', '), ip: ctx.ip, requestId: ctx.requestId });
  return getCms();
}

async function revalidateWebsite(sections: string[]) {
  if (!env.WEBSITE_REVALIDATE_URL || !env.REVALIDATE_SECRET) return;
  try {
    const res = await fetch(env.WEBSITE_REVALIDATE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-revalidate-secret': env.REVALIDATE_SECRET },
      body: JSON.stringify({ tag: PUBLIC_TAG, sections }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) logger.warn({ status: res.status }, 'Website revalidation failed');
  } catch (err) {
    logger.warn({ err }, 'Website revalidation unreachable');
  }
}

export async function publish(note: string | undefined, ctx: Ctx) {
  const doc = await ensureContent();
  const sections = changedSections(doc.published, doc.draft);
  if (!sections.length) throw ApiError.badRequest('There are no unpublished changes');
  const version = doc.version + 1;
  await ContentVersion.create({ version: doc.version, content: doc.published, sections: [], note: 'Previous live version', by: doc.publishedBy, at: doc.publishedAt }).catch(() => undefined);
  doc.published = clone(doc.draft);
  doc.version = version;
  doc.publishedAt = new Date();
  doc.publishedBy = ctx.user?.name;
  doc.markModified('published');
  await doc.save();
  await ContentVersion.updateOne({ version }, { $set: { content: doc.published, sections, note, by: ctx.user?.name, at: doc.publishedAt } }, { upsert: true });
  const stale = await ContentVersion.find({}, { version: 1 }).sort({ version: -1 }).skip(HISTORY_LIMIT).lean();
  if (stale.length) await ContentVersion.deleteMany({ version: { $in: stale.map((s) => s.version) } });
  await invalidateTags(PUBLIC_TAG);
  void revalidateWebsite(sections);
  await recordAudit({ user: ctx.user, module: 'website', action: 'Published website', entity: `v${version}`, detail: sections.map((s) => CMS_SECTIONS[s]).join(', '), ip: ctx.ip, requestId: ctx.requestId });
  return getCms();
}

export async function listVersions() {
  return ContentVersion.find({}, { content: 0, _id: 0 }).sort({ version: -1 }).limit(HISTORY_LIMIT).lean();
}

export async function restoreVersion(version: number, ctx: Ctx) {
  const v = await ContentVersion.findOne({ version }).lean();
  if (!v) throw ApiError.notFound('Version not found');
  return saveDraft(v.content as Content, undefined, ctx);
}

export async function resetDraft(ctx: Ctx) {
  const doc = await ensureContent();
  doc.draft = clone(loadSnapshot().cms);
  doc.draftSavedAt = new Date();
  doc.draftSavedBy = ctx.user?.name;
  doc.markModified('draft');
  await doc.save();
  await recordAudit({ user: ctx.user, module: 'website', action: 'Reset website draft to defaults', entity: 'site_content', ip: ctx.ip, requestId: ctx.requestId });
  return getCms();
}

export const publicContent = () =>
  cached(`public:content`, 300, async () => {
    const doc = await ensureContent();
    return { version: doc.version, publishedAt: doc.publishedAt, content: doc.published as Content };
  }, [PUBLIC_TAG]);

// ---------------------------------------------------------------- enquiries
export interface EnquiryInput {
  name: string;
  company?: string;
  email: string;
  phone: string;
  projectType?: string;
  location?: string;
  requirement?: string;
  message?: string;
}

/** Website "Project type" → Marketing Lead "Interest"; unmatched types stay in the lead notes only. */
const LEAD_INTEREST: Record<string, string> = {
  'Commercial Interior Fit-Out': 'Interior Fit-Out',
  'Corporate Office': 'Commercial Interiors',
  Healthcare: 'Healthcare',
  Hospitality: 'Hospitality',
  Education: 'Education',
  'Construction / Finishing Works': 'Construction',
};

type EnquiryDoc = InstanceType<typeof Enquiry>;

/** Creates the Marketing Lead for an enquiry once; returns the lead code. */
export async function leadFromEnquiry(e: EnquiryDoc): Promise<string> {
  if (e.leadCode) return e.leadCode;
  const notes = [
    `Website enquiry ${e.code}`,
    e.projectType && `Project type: ${e.projectType}`,
    e.requirement && `Requirement: ${e.requirement}`,
    `Email: ${e.email}`,
    e.message && `Message: ${e.message}`,
  ].filter(Boolean).join('\n');
  const lead = await leadsRegister.service.create({
    date: e.date, company: e.company || e.name, contact: e.name, phone: e.phone, email: e.email,
    source: 'Website', interest: LEAD_INTEREST[e.projectType ?? ''], location: e.location, notes, status: 'New',
    enquiryCode: e.code,
  }, { system: true, source: 'website' });
  await Enquiry.updateOne({ _id: e._id }, { $set: { leadCode: lead.id } });
  return lead.id as string;
}

export async function submitEnquiry(input: EnquiryInput, meta: { ip?: string; userAgent?: string }) {
  const dupe = await Enquiry.exists({ email: input.email, message: input.message ?? '', createdAt: { $gt: new Date(Date.now() - 10 * 60_000) } });
  if (dupe) return { received: true };
  const e = await Enquiry.create({ ...input, code: await nextCode('ENQ', undefined, 2), date: nowIst().date, status: 'New', ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) });
  const leadCode = await leadFromEnquiry(e).catch((err) => {
    logger.error({ err, enquiry: e.code }, 'Could not create marketing lead from website enquiry');
    return undefined;
  });
  await notify({
    title: 'New website enquiry',
    message: `${e.name}${e.company ? ` · ${e.company}` : ''} — ${e.projectType ?? 'General'}${leadCode ? ` · Lead ${leadCode}` : ''}`,
    category: 'Website', link: leadCode ? '/marketing/leads' : '/website', roles: ['super_admin', 'marketing'],
  });
  return { received: true, reference: e.code };
}

export async function listEnquiries(q: { page: number; limit: number; status?: string; q?: string }) {
  const f: Record<string, unknown> = { deletedAt: null };
  if (q.status) f.status = q.status;
  if (q.q) f.$or = ['name', 'company', 'email', 'phone', 'location', 'code'].map((k) => ({ [k]: { $regex: escapeRegex(q.q!), $options: 'i' } }));
  const [items, total] = await Promise.all([
    Enquiry.find(f).select('-ip -userAgent').sort({ date: -1, createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    Enquiry.countDocuments(f),
  ]);
  const codes = items.map((d) => d.leadCode).filter(Boolean);
  const leads = codes.length ? await leadsRegister.model.find({ code: { $in: codes }, deletedAt: null }, { code: 1, status: 1, owner: 1 }).lean<{ code: string; status?: string; owner?: string }[]>() : [];
  const byCode = new Map(leads.map((l) => [l.code, l]));
  return {
    items: items.map((d) => {
      const lead = d.leadCode ? byCode.get(d.leadCode) : undefined;
      return { ...d.toJSON(), leadStatus: lead?.status ?? null, leadOwner: lead?.owner ?? null };
    }),
    total,
  };
}

export async function updateEnquiry(code: string, patch: { status?: string; notes?: string }, ctx: Ctx) {
  const e = await Enquiry.findOneAndUpdate({ code, deletedAt: null }, { $set: { ...patch, updatedBy: ctx.user?.id } }, { new: true, runValidators: true });
  if (!e) throw ApiError.notFound('Enquiry not found');
  await recordAudit({ user: ctx.user, module: 'website', action: 'Updated enquiry', entity: code, detail: patch.status, ip: ctx.ip, requestId: ctx.requestId });
  return e.toJSON();
}
