import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { created, noContent, ok, pageMeta } from '../../core/http/respond.js';
import { zBool, zObjectId, zText } from '../../core/http/zod.js';
import { ROLE_KEYS } from '../rbac/rbac.generated.js';
import { recordAudit } from '../audit/audit.service.js';
import { deliverNotification, listFor, markRead } from './notification.service.js';

export const notificationRouter = Router();

/** Everyone can read their own notifications — no module permission required. */
notificationRouter.get(
  '/',
  validate({ query: z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(30), unread: zBool.optional() }) }),
  async (req, res) => {
    const q = req.valid.query;
    const { items, total, unread } = await listFor(req.user!, q);
    ok(res, items, { ...pageMeta(q.page, q.limit, total), unread });
  },
);

notificationRouter.post('/read-all', async (req, res) => {
  await markRead(req.user!);
  noContent(res);
});

notificationRouter.post('/:id/read', validate({ params: z.object({ id: zObjectId }) }), async (req, res) => {
  await markRead(req.user!, req.valid.params.id);
  noContent(res);
});

notificationRouter.post(
  '/',
  authorize('notifications', 'create'),
  validate({
    body: z.object({
      title: zText(200).min(1),
      message: zText(1000).optional(),
      link: z.string().regex(/^\/[A-Za-z0-9/_\-?=&.]*$/, 'Link must be an ERP path').max(300).optional(),
      category: zText(40).optional(),
      roles: z.array(z.enum(ROLE_KEYS)).max(20).optional(),
    }),
  }),
  async (req, res) => {
    await deliverNotification({ ...req.body, actor: req.user!.name });
    await recordAudit({ user: req.user, module: 'notifications', action: 'Sent notification', detail: req.body.title, ip: req.ip, requestId: String(req.id) });
    created(res, { sent: true });
  },
);
