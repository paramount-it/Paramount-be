import type { Schema } from 'mongoose';

/** Paths added by basePlugin, for typing models: mongoose.model<InferSchemaType<typeof s> & BaseFields>(…). */
export interface BaseFields {
  code: string;
  createdBy?: string;
  updatedBy?: string;
  deletedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Shared fields for every business record:
 *  - code: human-readable id shown in the ERP (EXP-0001) and used in URLs
 *  - createdBy / updatedBy: user ids for the audit trail
 *  - deletedAt: soft delete (records are never physically removed from the UI)
 * JSON output exposes `id` = code and hides Mongo internals.
 */
export function basePlugin(schema: Schema, opts: { codeRequired?: boolean } = {}) {
  schema.add({
    code: { type: String, required: opts.codeRequired ?? true, trim: true },
    createdBy: { type: String },
    updatedBy: { type: String },
    deletedAt: { type: Date, default: null },
  });
  schema.index({ code: 1 }, { unique: true });
  schema.index({ deletedAt: 1, createdAt: -1 });
  schema.set('timestamps', true);
  schema.set('toJSON', {
    virtuals: false,
    versionKey: false,
    transform: (_doc, ret: Record<string, unknown>) => {
      ret.id = ret.code;
      delete ret._id;
      delete ret.code;
      delete ret.deletedAt;
      return ret;
    },
  });
}

/** Same transform for lean() results. */
export function toApi<T extends Record<string, any>>(doc: T | null | undefined): Record<string, unknown> | null {
  if (!doc) return null;
  const { _id, __v, code, deletedAt, ...rest } = doc as Record<string, unknown>;
  void _id;
  void __v;
  void deletedAt;
  return { id: code, ...rest };
}
