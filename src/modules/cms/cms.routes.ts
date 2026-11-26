import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { ok, pageMeta } from '../../core/http/respond.js';
import { listQuery, zCode, zText } from '../../core/http/zod.js';
import { ctxOf } from '../../core/crud/register.js';
import { CMS_SECTIONS, ENQUIRY_STATUSES } from './cms.model.js';
import * as cms from './cms.service.js';

export const cmsRouter = Router();

const content = z.object(Object.fromEntries(Object.keys(CMS_SECTIONS).map((k) => [k, z.unknown().optional()]))).strict();

cmsRouter.get('/', authorize('website', 'view'), async (_req, res) => {
  ok(res, await cms.getCms());
});

cmsRouter.put('/draft', authorize('website', 'edit'), validate({ body: z.object({ content, rev: z.number().int().optional() }) }), async (req, res) => {
  ok(res, await cms.saveDraft(req.body.content, req.body.rev, ctxOf(req)));
});

cmsRouter.post('/publish', authorize('website', 'edit'), validate({ body: z.object({ note: zText(300).optional() }) }), async (req, res) => {
  ok(res, await cms.publish(req.body.note, ctxOf(req)));
});

cmsRouter.post('/reset', authorize('website', 'edit'), async (req, res) => {
  ok(res, await cms.resetDraft(ctxOf(req)));
});

cmsRouter.get('/versions', authorize('website', 'view'), async (_req, res) => {
  ok(res, await cms.listVersions());
});

cmsRouter.get('/company-profile', authorize('website', 'view'), async (req, res) => {
  // First download after a CMS publish may rebuild the PDF (Chrome print) — allow several minutes.
  req.setTimeout(10 * 60 * 1000);
  res.setTimeout(10 * 60 * 1000);
  const { streamCompanyProfile } = await import('./companyProfile.js');
  await streamCompanyProfile(res);
});

cmsRouter.post('/versions/:version/restore', authorize('website', 'edit'), validate({ params: z.object({ version: z.coerce.number().int().min(1) }) }), async (req, res) => {
  ok(res, await cms.restoreVersion(req.valid.params.version, ctxOf(req)));
});

cmsRouter.get(
  '/enquiries',
  authorize('website', 'view'),
  validate({ query: listQuery.extend({ status: z.enum(ENQUIRY_STATUSES).optional() }) }),
  async (req, res) => {
    const q = req.valid.query;
    const { items, total } = await cms.listEnquiries(q);
    ok(res, items, pageMeta(q.page, q.limit, total));
  },
);

cmsRouter.patch(
  '/enquiries/:id',
  authorize('website', 'edit'),
  validate({ params: z.object({ id: zCode }), body: z.object({ status: z.enum(ENQUIRY_STATUSES).optional(), notes: zText(2000).optional() }) }),
  async (req, res) => {
    ok(res, await cms.updateEnquiry(req.valid.params.id, req.body, ctxOf(req)));
  },
);
