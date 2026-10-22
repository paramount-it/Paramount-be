import mongoose from 'mongoose';
import type { PermissionSet } from './rbac.generated.js';

export interface RoleDoc {
  key: string;
  label: string;
  permissions: Record<string, PermissionSet>;
  system: boolean;
  updatedBy?: string;
}

const roleSchema = new mongoose.Schema<RoleDoc>(
  {
    key: { type: String, required: true, unique: true, match: /^[a-z][a-z0-9_]{1,40}$/ },
    label: { type: String, required: true, trim: true, maxlength: 80 },
    permissions: { type: mongoose.Schema.Types.Mixed, default: {} },
    system: { type: Boolean, default: false },
    updatedBy: String,
  },
  { timestamps: true, minimize: false },
);

export const Role = mongoose.model<RoleDoc>('Role', roleSchema, 'roles');
