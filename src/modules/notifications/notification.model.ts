import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    category: { type: String, default: 'General', maxlength: 40 },
    title: { type: String, required: true, maxlength: 200 },
    message: { type: String, maxlength: 1000 },
    link: { type: String, maxlength: 300 },
    actor: { type: String, maxlength: 120 },
    /** Empty audience lists = everyone. */
    audienceRoles: { type: [String], default: [], index: true },
    audienceUsers: { type: [String], default: [], index: true },
    readBy: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false },
);
notificationSchema.index({ createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 86400 });

export const Notification = mongoose.model('Notification', notificationSchema, 'notifications');
