import { z } from 'zod';
import { ctxOf, defineRegister } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { authorize } from '../../../core/middleware/auth.js';
import { validate } from '../../../core/middleware/validate.js';
import { ok } from '../../../core/http/respond.js';
import { zCode, zText } from '../../../core/http/zod.js';
import type { FieldDef } from '../../../core/crud/fields.js';
import { notify } from '../../notifications/notification.service.js';
import { User } from '../../users/user.model.js';
import { resolveStaff } from '../../hr/employees/staffRefs.js';

export const TASK_STATUSES = ['Pending', 'In Progress', 'Completed', 'Verified'];

const fields: FieldDef[] = [
  { key: 'title', label: 'Title', type: 'text', required: true },
  { key: 'description', label: 'Description', type: 'textarea' },
  { key: 'project', label: 'Project', type: 'text', ref: 'PROJECT_NAMES' },
  { key: 'site', label: 'Site', type: 'text' },
  { key: 'assignee', label: 'Assignee', type: 'text', required: true, ref: 'STAFF', staff: { idKey: 'assigneeId' } },
  { key: 'assigneeId', label: 'Assignee (employee)', type: 'text' },
  { key: 'priority', label: 'Priority', type: 'select', options: ['High', 'Medium', 'Low'], default: 'Medium' },
  { key: 'start', label: 'Start', type: 'date' },
  { key: 'due', label: 'Due', type: 'date' },
  { key: 'status', label: 'Status', type: 'select', options: TASK_STATUSES, default: 'Pending' },
  { key: 'remarks', label: 'Remarks', type: 'textarea' },
  { key: 'attachment', label: 'Attachment', type: 'file' },
  { key: 'proof', label: 'Proof of Work', type: 'file' },
];

async function tellAssignee(task: Record<string, any>, title: string) {
  const who = task.assigneeId ? { employeeId: task.assigneeId } : { employeeName: task.assignee };
  const u = await User.findOne({ ...who, deletedAt: null, status: 'Active' }, { code: 1 }).lean();
  if (u) await notify({ title, message: task.title, category: 'Tasks', link: '/tasks', users: [u.code] });
}

export const tasksRegister = defineRegister({
  module: 'tasks', path: '/tasks', prefix: 'T', title: 'Task', dateKey: 'due', fields,
  ownerField: 'assignee',
  hooks: {
    beforeCreate(d) {
      if (d.start && d.due && d.due < d.start) throw ApiError.validation([{ path: 'due', message: 'Due date cannot be before start' }]);
      return resolveStaff(fields, d);
    },
    beforeUpdate(existing, patch) {
      if (existing.status === 'Verified') throw ApiError.conflict('Verified tasks are locked');
      return resolveStaff(fields, patch, existing);
    },
    async afterWrite(after, before) {
      if (!before || before.assignee !== after.assignee || before.assigneeId !== after.assigneeId) await tellAssignee(after, 'New task assigned to you');
    },
  },
  /** Assignees without edit rights can still move their own task along and attach proof. */
  extend(router, reg) {
    router.post(
      '/:id/progress',
      authorize('tasks', 'view'),
      validate({ params: z.object({ id: zCode }), body: z.object({ status: z.enum(['Pending', 'In Progress', 'Completed']).optional(), remarks: zText(2000).optional(), proof: zText(500).optional() }) }),
      async (req, res) => {
        const ctx = ctxOf(req);
        const task = await reg.service.getRaw(req.valid.params.id, ctx);
        if (task.assignee !== req.user!.employeeName) throw ApiError.forbidden('Only the assignee can update progress');
        ok(res, await reg.service.update(task.code, req.body, { ...ctx, system: true }));
      },
    );
  },
});
