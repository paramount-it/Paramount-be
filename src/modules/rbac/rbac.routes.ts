import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../../core/middleware/auth.js';
import { validate } from '../../core/middleware/validate.js';
import { ok } from '../../core/http/respond.js';
import { recordAudit } from '../audit/audit.service.js';
import { ACTIONS, MODULES } from './rbac.generated.js';
import { getPermissions, listRoles, updateRolePermissions } from './rbac.service.js';

export const rbacRouter = Router();

rbacRouter.get('/modules', (_req, res) => {
  ok(res, { modules: MODULES, actions: ACTIONS });
});

rbacRouter.get('/me', async (req, res) => {
  ok(res, await getPermissions(req.user!.role));
});

rbacRouter.get('/roles', authorize('permissions', 'view'), async (_req, res) => {
  ok(res, await listRoles());
});

const permSet = z.object(Object.fromEntries(ACTIONS.map((a) => [a, z.boolean().optional()]))).strict();

rbacRouter.put(
  '/roles/:key',
  authorize('permissions', 'edit'),
  validate({ params: z.object({ key: z.string().regex(/^[a-z_]{2,40}$/) }), body: z.object({ permissions: z.record(permSet) }) }),
  async (req, res) => {
    const { before, after } = await updateRolePermissions(req.valid.params.key, req.body.permissions, req.user!.id);
    await recordAudit({ user: req.user, module: 'permissions', action: 'Updated role permissions', entity: req.valid.params.key, before, after, ip: req.ip, requestId: String(req.id) });
    ok(res, { key: req.valid.params.key, permissions: after });
  },
);
