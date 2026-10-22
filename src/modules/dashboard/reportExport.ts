import { Router } from 'express';
import { z } from 'zod';
import { cloudinary, cloudinaryEnabled } from '../../config/cloudinary.js';
import { env } from '../../config/env.js';
import { registry } from '../../core/crud/register.js';
import { enqueue } from '../../core/queue/queue.js';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { ApiError } from '../../core/http/ApiError.js';
import { ok } from '../../core/http/respond.js';
import { zDate } from '../../core/http/zod.js';
import { nextCode } from '../../core/db/counter.js';
import type { AuthUser } from '../auth/auth.types.js';
import { can } from '../rbac/rbac.service.js';
import { notify } from '../notifications/notification.service.js';
import { Asset } from '../uploads/asset.model.js';

export interface ExportJob {
  module: string;
  from?: string;
  to?: string;
  user: AuthUser;
}

/** Builds the CSV with the requester's own scoping and stores it as a private Cloudinary file. */
export async function exportReport(job: ExportJob) {
  const reg = registry.get(job.module);
  if (!reg) throw new Error(`Unknown module ${job.module}`);
  const csv = await reg.service.exportRows({ from: job.from, to: job.to }, { user: job.user });
  if (!cloudinaryEnabled) return { bytes: csv.length, stored: false };
  const res = await new Promise<{ public_id: string; bytes: number }>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ folder: `${env.CLOUDINARY_FOLDER}/exports`, resource_type: 'raw', type: 'authenticated', format: 'csv' }, (err, r) => (err || !r ? reject(err) : resolve(r)))
      .end(Buffer.from(csv, 'utf8'));
  });
  const asset = await Asset.create({
    code: await nextCode('AST', undefined, 6), publicId: res.public_id, resourceType: 'raw', deliveryType: 'authenticated', visibility: 'private',
    format: 'csv', mime: 'text/csv', bytes: res.bytes, originalName: `${reg.meta.title} export.csv`, module: job.module, ownerId: job.user.id, createdBy: job.user.id,
  });
  await notify({ title: `${reg.meta.title} export is ready`, message: 'Open it from your notifications.', category: 'Reports', link: `/files/${asset.code}`, users: [job.user.id] });
  return { asset: asset.code };
}

export const exportRouter = Router();

exportRouter.post(
  '/:module',
  authorize('reports', 'export'),
  validate({ params: z.object({ module: z.string().regex(/^[a-z_]{2,40}$/) }), body: z.object({ from: zDate.optional(), to: zDate.optional() }) }),
  async (req, res) => {
    const { module } = req.valid.params;
    if (!registry.has(module)) throw ApiError.notFound('Unknown module');
    if (!(await can(req.user, module, 'export'))) throw ApiError.forbidden();
    const data: ExportJob = { module, from: req.body.from, to: req.body.to, user: req.user! };
    await enqueue('reports', 'export', data, () => exportReport(data));
    ok(res, { queued: true }, undefined, 202);
  },
);
