import mongoose, { type InferSchemaType } from 'mongoose';
import { basePlugin, type BaseFields } from '../../core/db/basePlugin.js';

export const CMS_SECTIONS: Record<string, string> = {
  home: 'Home', about: 'About Us', services: 'Services', industries: 'Industries & Why Us', projects: 'Projects',
  gallery: 'Gallery', partners: 'Partners & Clients', contact: 'Contact Us', footer: 'Footer', seo: 'SEO', site: 'Site Settings',
};

/** Single document (_id "main") holding the working draft and the published website content. */
const siteContentSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'main' },
    draft: { type: mongoose.Schema.Types.Mixed, required: true },
    published: { type: mongoose.Schema.Types.Mixed, required: true },
    version: { type: Number, default: 1 },
    draftSavedAt: Date,
    draftSavedBy: String,
    publishedAt: Date,
    publishedBy: String,
    /** Last company-profile PDF uploaded for `version`. Survives a server restart. */
    profilePdf: {
      version: Number,
      buildRev: Number,
      url: String,
      publicId: String,
    },
  },
  { minimize: false, versionKey: 'rev', optimisticConcurrency: true },
);
export const SiteContent = mongoose.model('SiteContent', siteContentSchema, 'site_content');

const contentVersionSchema = new mongoose.Schema(
  {
    version: { type: Number, required: true, unique: true },
    content: { type: mongoose.Schema.Types.Mixed, required: true },
    sections: [String],
    note: String,
    at: { type: Date, default: Date.now },
    by: String,
  },
  { minimize: false, versionKey: false },
);
export const ContentVersion = mongoose.model('ContentVersion', contentVersionSchema, 'content_versions');

export const ENQUIRY_STATUSES = ['New', 'In Review', 'Converted', 'Closed'] as const;

const enquirySchema = new mongoose.Schema({
  name: { type: String, required: true },
  company: String,
  email: { type: String, required: true },
  phone: { type: String, required: true },
  projectType: String,
  location: String,
  requirement: String,
  message: String,
  date: { type: String, required: true },
  status: { type: String, enum: ENQUIRY_STATUSES, default: 'New' },
  notes: String,
  /** Marketing lead created from this enquiry. */
  leadCode: String,
  ip: String,
  userAgent: String,
});
enquirySchema.plugin(basePlugin);
enquirySchema.index({ status: 1, date: -1 });
export const Enquiry = mongoose.model<InferSchemaType<typeof enquirySchema> & BaseFields>('Enquiry', enquirySchema, 'enquiries');
