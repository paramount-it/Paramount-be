import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { listQuery } from '../../core/http/zod.js';
import { ok, pageMeta } from '../../core/http/respond.js';
import { listAudit } from './audit.service.js';

export const auditRouter = Router();

auditRouter.get(
  '/',
  authorize('audit_logs', 'view'),
  validate({ query: listQuery.extend({ module: z.string().max(60).optional(), user: z.string().max(120).optional() }) }),
  async (req, res) => {
    const q = req.valid.query;
    const { items, total } = await listAudit(q);
    ok(res, items, pageMeta(q.page, q.limit, total));
  },
);
