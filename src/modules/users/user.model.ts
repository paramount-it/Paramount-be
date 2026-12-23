import mongoose from 'mongoose';
import { basePlugin } from '../../core/db/basePlugin.js';

export interface UserDoc {
  code: string;
  email: string;
  name: string;
  passwordHash: string;
  role: string;
  employeeId?: string;
  employeeName?: string;
  sites: string[];
  status: 'Active' | 'Disabled';
  tokenVersion: number;
  failedLogins: number;
  lockUntil?: Date | null;
  mustChangePassword: boolean;
  passwordChangedAt?: Date;
  lastLoginAt?: Date;
  lastLoginIp?: string;
  /** App account-deletion request. Login stays open until deletionDueAt so the employee can cancel. */
  deletionRequestedAt?: Date | null;
  deletionDueAt?: Date | null;
  /** Set once a deleted app account's personal data has been removed. */
  dataErasedAt?: Date | null;
  deletedAt?: Date | null;
  createdBy?: string;
  updatedBy?: string;
}

const userSchema = new mongoose.Schema<UserDoc>({
  email: { type: String, required: true, lowercase: true, trim: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, required: true, index: true },
  employeeId: { type: String, index: true },
  employeeName: String,
  sites: { type: [String], default: [] },
  status: { type: String, enum: ['Active', 'Disabled'], default: 'Active' },
  tokenVersion: { type: Number, default: 0 },
  failedLogins: { type: Number, default: 0 },
  lockUntil: { type: Date, default: null },
  mustChangePassword: { type: Boolean, default: true },
  passwordChangedAt: Date,
  lastLoginAt: Date,
  lastLoginIp: String,
  deletionRequestedAt: { type: Date, default: null },
  deletionDueAt: { type: Date, default: null },
  dataErasedAt: { type: Date, default: null },
});
userSchema.index({ deletionDueAt: 1 }, { partialFilterExpression: { deletionDueAt: { $type: 'date' } } });
userSchema.plugin(basePlugin);
userSchema.index({ email: 1 }, { unique: true });
userSchema.set('toJSON', {
  versionKey: false,
  transform: (_d, ret: any) => {
    ret.id = ret.code;
    for (const k of ['_id', 'code', 'passwordHash', 'tokenVersion', 'failedLogins', 'deletedAt']) delete ret[k];
    return ret;
  },
});

export const User = mongoose.model<UserDoc>('User', userSchema, 'users');
