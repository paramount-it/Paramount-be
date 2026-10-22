import { enqueue } from '../../core/queue/queue.js';
import type { AuthUser } from '../auth/auth.types.js';
import { Notification } from './notification.model.js';

export interface NotifyInput {
  title: string;
  message?: string;
  link?: string;
  category?: string;
  actor?: string;
  roles?: string[];
  users?: string[];
}

/** Persists a notification for the given roles/users. Runs on the worker when queues are enabled. */
export async function deliverNotification(n: NotifyInput) {
  await Notification.create({
    title: n.title, message: n.message, link: n.link, category: n.category ?? 'General', actor: n.actor,
    audienceRoles: n.roles ?? [], audienceUsers: n.users ?? [],
  });
}

export const notify = (n: NotifyInput) => enqueue('notifications', 'deliver', n, () => deliverNotification(n));

const audienceOf = (u: AuthUser) => ({
  $or: [
    { audienceRoles: u.role },
    { audienceUsers: u.id },
    { audienceRoles: { $size: 0 }, audienceUsers: { $size: 0 } },
  ],
});

export async function listFor(u: AuthUser, q: { page: number; limit: number; unread?: boolean }) {
  const filter: Record<string, unknown> = { ...audienceOf(u), ...(q.unread ? { readBy: { $ne: u.id } } : {}) };
  const [items, total, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ ...audienceOf(u), readBy: { $ne: u.id } }),
  ]);
  return {
    items: items.map(({ _id, readBy, audienceRoles, audienceUsers, ...n }) => {
      void audienceRoles; void audienceUsers;
      return { id: String(_id), ...n, read: (readBy as string[]).includes(u.id) };
    }),
    total,
    unread,
  };
}

export async function markRead(u: AuthUser, id?: string) {
  const filter = id ? { _id: id, ...audienceOf(u) } : audienceOf(u);
  await Notification.updateMany(filter, { $addToSet: { readBy: u.id } });
}
