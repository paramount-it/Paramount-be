import mongoose, { type InferSchemaType } from 'mongoose';
import { basePlugin, type BaseFields } from '../../core/db/basePlugin.js';

const assetSchema = new mongoose.Schema({
  publicId: { type: String, required: true },
  resourceType: { type: String, enum: ['image', 'raw', 'video'], required: true },
  deliveryType: { type: String, enum: ['upload', 'authenticated'], required: true },
  visibility: { type: String, enum: ['public', 'private'], required: true },
  url: String,
  format: String,
  mime: String,
  bytes: Number,
  width: Number,
  height: Number,
  originalName: String,
  module: { type: String, index: true },
  ownerId: { type: String, index: true },
});
assetSchema.plugin(basePlugin);

export const Asset = mongoose.model<InferSchemaType<typeof assetSchema> & BaseFields>('Asset', assetSchema, 'assets');
