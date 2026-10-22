import { defineRegister } from '../../../core/crud/register.js';
import { ApiError } from '../../../core/http/ApiError.js';
import { invalidateTags } from '../../../core/cache/cache.js';
import type { FieldDef } from '../../../core/crud/fields.js';
import { COORDINATOR_ROLES, MANAGER_ROLES, resolveStaff } from '../../hr/employees/staffRefs.js';

export const PROJECT_STATUSES = ['Planning', 'In Progress', 'On Hold', 'Completed'];

const fields: FieldDef[] = [
  { key: 'name', label: 'Project Name', type: 'text', required: true },
  { key: 'client', label: 'Client', type: 'text', required: true, ref: 'CLIENTS' },
  { key: 'site', label: 'Site / Location', type: 'text', required: true },
  { key: 'value', label: 'Contract Value (₹)', type: 'number' },
  { key: 'start', label: 'Start Date', type: 'date' },
  { key: 'end', label: 'End Date', type: 'date' },
  { key: 'status', label: 'Status', type: 'select', options: PROJECT_STATUSES, default: 'Planning' },
  { key: 'progress', label: 'Progress (%)', type: 'number', default: 0 },
  { key: 'manager', label: 'Project Manager', type: 'text', ref: 'STAFF', staff: { idKey: 'managerId', roles: MANAGER_ROLES } },
  { key: 'managerId', label: 'Project Manager (employee)', type: 'text' },
  { key: 'coordinator', label: 'Coordinator', type: 'text', ref: 'STAFF', staff: { idKey: 'coordinatorId', roles: COORDINATOR_ROLES } },
  { key: 'coordinatorId', label: 'Coordinator (employee)', type: 'text' },
];

function check(d: Record<string, any>) {
  if (d.progress !== undefined && (d.progress < 0 || d.progress > 100)) throw ApiError.validation([{ path: 'progress', message: 'Progress must be 0–100' }]);
  if (d.start && d.end && d.end < d.start) throw ApiError.validation([{ path: 'end', message: 'End date cannot be before start date' }]);
}

export const projectsRegister = defineRegister({
  module: 'projects', path: '/projects', prefix: 'P', title: 'Project', dateKey: 'start', fields,
  hooks: {
    async beforeCreate(data) {
      check(data);
      if (await projectsRegister.model.exists({ name: data.name, deletedAt: null })) throw ApiError.conflict('A project with this name already exists');
      return resolveStaff(fields, data);
    },
    async beforeUpdate(existing, patch) {
      check({ ...existing, ...patch });
      if (patch.name && patch.name !== existing.name && (await projectsRegister.model.exists({ name: patch.name, deletedAt: null, _id: { $ne: existing._id } }))) {
        throw ApiError.conflict('A project with this name already exists');
      }
      return resolveStaff(fields, patch, existing);
    },
    async afterWrite() {
      await invalidateTags('lookups', 'public-content');
    },
  },
});
