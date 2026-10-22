import mongoose from 'mongoose';

const auditSchema = new mongoose.Schema(
  {
    at: { type: Date, default: () => new Date(), index: true },
    userId: { type: String, index: true },
    userName: String,
    role: String,
    module: { type: String, index: true },
    action: { type: String, required: true },
    entity: { type: String, index: true },
    detail: String,
    changes: { type: mongoose.Schema.Types.Mixed },
    ip: String,
    requestId: String,
  },
  { versionKey: false },
);

export const AuditLog = mongoose.model('AuditLog', auditSchema, 'audit_logs');
