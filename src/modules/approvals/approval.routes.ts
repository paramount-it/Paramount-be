import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { ok, pageMeta } from '../../core/http/respond.js';
import { zCode, zText } from '../../core/http/zod.js';
import { ctxOf } from '../../core/crud/register.js';
import { decide, listApprovals } from './approval.service.js';

export const approvalRouter = Router();

approvalRouter.get(
  '/',
  authorize('approvals', 'view'),
  validate({
    query: z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(25),
      status: z.enum(['Pending', 'Approved', 'Rejected']).optional(),
      module: z.string().max(60).optional(),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const { items, total } = await listApprovals(ctxOf(req), q);
    ok(res, items, pageMeta(q.page, q.limit, total));
  },
);

approvalRouter.post(
  '/:id/decide',
  authorize('approvals', 'approve'),
  validate({ params: z.object({ id: zCode }), body: z.object({ decision: z.enum(['Approved', 'Rejected']), remarks: zText(500).optional() }) }),
  async (req, res) => {
    ok(res, await decide(req.valid.params.id, req.body.decision, req.body.remarks, ctxOf(req)));
  },
);
