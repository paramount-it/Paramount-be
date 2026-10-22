import mongoose from 'mongoose';
import { basePlugin } from '../../core/db/basePlugin.js';

const approvalSchema = new mongoose.Schema({
  module: { type: String, required: true, index: true },
  moduleLabel: String,
  entity: { type: String, required: true },
  title: { type: String, required: true },
  requestedBy: String,
  amount: String,
  date: String,
  status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending', index: true },
  decidedBy: String,
  decidedAt: Date,
  remarks: String,
});
approvalSchema.plugin(basePlugin);
approvalSchema.index({ module: 1, entity: 1 }, { unique: true });

export const Approval = mongoose.model('Approval', approvalSchema, 'approvals');
