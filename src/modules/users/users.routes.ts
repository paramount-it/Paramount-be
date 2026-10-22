import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { created, noContent, ok, pageMeta } from '../../core/http/respond.js';
import { zCode, zText } from '../../core/http/zod.js';
import { ctxOf } from '../../core/crud/register.js';
import * as users from './users.service.js';
export const usersRouter = Router();
const idParam = z.object({ id: zCode });
const body = z.object({
  name: zText(120).min(1),
  email: z.string().trim().toLowerCase().email().max(200),
  role: z.string().regex(/^[a-z_]{2,40}$/),
  employeeId: zCode.optional().or(z.literal('')),
  sites: z.array(zText(120)).max(20).optional(),
  status: z.enum(['Active', 'Disabled']).optional(),
  password: z.string().min(1).max(200).optional(),
});

usersRouter.get(
  '/',
  authorize('users_roles', 'view'),
  validate({
    query: z.object({
      page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(200).default(50),
      q: z.string().max(100).optional(), role: z.string().max(40).optional(), status: z.enum(['Active', 'Disabled']).optional(),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const { items, total } = await users.listUsers(q);
    ok(res, items, pageMeta(q.page, q.limit, total));
  },
);

usersRouter.post('/', authorize('users_roles', 'create'), validate({ body }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  created(res, await users.createUser({ ...req.body, employeeId: req.body.employeeId || undefined }, ctxOf(req)));
});

usersRouter.patch('/:id', authorize('users_roles', 'edit'), validate({ params: idParam, body: body.omit({ email: true, password: true }).partial() }), async (req, res) => {
  ok(res, await users.updateUser(req.valid.params.id, req.body, ctxOf(req)));
});

usersRouter.post('/:id/reset-password', authorize('users_roles', 'edit'), validate({ params: idParam }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  ok(res, await users.resetPassword(req.valid.params.id, ctxOf(req)));
});

usersRouter.post('/:id/unlock', authorize('users_roles', 'edit'), validate({ params: idParam }), async (req, res) => {
  await users.unlockUser(req.valid.params.id, ctxOf(req));
  noContent(res);
});

usersRouter.delete('/:id', authorize('users_roles', 'delete'), validate({ params: idParam }), async (req, res) => {
  await users.deleteUser(req.valid.params.id, ctxOf(req));
  noContent(res);
});
