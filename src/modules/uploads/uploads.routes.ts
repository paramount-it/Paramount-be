import { Router, type Request } from 'express';
import { z } from 'zod';
import { validate } from '../../core/middleware/validate.js';
import { uploadSingle } from '../../core/middleware/upload.js';
import { rateLimit } from '../../core/middleware/rateLimit.js';
import { ApiError } from '../../core/http/ApiError.js';
import { created, noContent, ok } from '../../core/http/respond.js';
import { zCode } from '../../core/http/zod.js';
import { ctxOf } from '../../core/crud/register.js';
import { can } from '../rbac/rbac.service.js';
import { MODULES } from '../rbac/rbac.generated.js';
import { deleteAsset, getAsset, registerVideo, signVideoUpload, uploadAsset } from './uploads.service.js';

export const uploadsRouter = Router();

/** Self-service modules where any user may attach their own proof (bills, claims, profile photo). */
const SELF_UPLOAD = new Set(['accounts_expenses', 'accounts_tada', 'leave', 'hr_grievances', 'attendance', 'tasks']);

uploadsRouter.post(
  '/',
  rateLimit({ name: 'upload', windowSec: 3600, max: 200, key: (req) => req.user!.id }),
  uploadSingle('file'),
  validate({ body: z.object({ module: z.string().refine((m) => m in MODULES, 'Unknown module'), visibility: z.enum(['public', 'private']).default('private') }) }),
  async (req, res) => {
    const { module, visibility } = req.body;
    const allowed = (await can(req.user, module, 'create')) || (await can(req.user, module, 'edit')) || (SELF_UPLOAD.has(module) && (await can(req.user, module, 'view')));
    if (!allowed) throw ApiError.forbidden();
    if (visibility === 'public' && !(await can(req.user, 'website', 'edit'))) throw ApiError.forbidden('Only website editors can upload public files');
    created(res, await uploadAsset(req.file, { module, visibility }, ctxOf(req)));
  },
);

const websiteEditor = async (req: Request) => {
  if (!(await can(req.user, 'website', 'edit'))) throw ApiError.forbidden('Only website editors can upload videos');
};

uploadsRouter.post(
  '/video/sign',
  rateLimit({ name: 'upload', windowSec: 3600, max: 200, key: (req) => req.user!.id }),
  async (req, res) => {
    await websiteEditor(req);
    ok(res, signVideoUpload('website'));
  },
);

uploadsRouter.post(
  '/video',
  validate({ body: z.object({ publicId: z.string().min(1).max(300), name: z.string().max(200).optional() }) }),
  async (req, res) => {
    await websiteEditor(req);
    const { publicId, name } = req.body as { publicId: string; name?: string };
    created(res, await registerVideo({ module: 'website', publicId, name }, ctxOf(req)));
  },
);

uploadsRouter.get('/:id', validate({ params: z.object({ id: zCode }), query: z.object({ download: z.enum(['1', 'true']).optional() }) }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  ok(res, await getAsset(req.valid.params.id, ctxOf(req), { download: Boolean(req.valid.query.download) }));
});

uploadsRouter.delete('/:id', validate({ params: z.object({ id: zCode }) }), async (req, res) => {
  await deleteAsset(req.valid.params.id, ctxOf(req));
  noContent(res);
});
