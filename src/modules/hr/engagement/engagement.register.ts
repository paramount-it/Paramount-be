import { defineRegister } from '../../../core/crud/register.js';
import { HEAD_OFFICE } from '../../lookups/lookups.routes.js';
import { notify, type NotifyInput } from '../../notifications/notification.service.js';
import { User } from '../../users/user.model.js';
import { Employee } from '../employees/employee.model.js';
import { engagementFields, engagementMeta } from './engagement.fields.generated.js';

type Doc = Record<string, any>;

const PUBLISHED = 'Published';

/** Login users whose employee record is (or is not) posted at Head Office. */
async function usersByPosting(atHeadOffice: boolean) {
  const codes = await Employee.distinct('code', { deletedAt: null, site: atHeadOffice ? HEAD_OFFICE : { $ne: HEAD_OFFICE } });
  if (!codes.length) return [];
  return User.distinct('code', { deletedAt: null, status: 'Active', employeeId: { $in: codes } }) as Promise<string[]>;
}

/** Who a communication reaches: everyone, a department's roles, or staff by where they are posted. Super Admins always see it. */
export async function audienceFor(audience: string | undefined): Promise<Pick<NotifyInput, 'roles' | 'users'>> {
  switch (audience) {
    case 'HR': return { roles: ['super_admin', 'hr'] };
    case 'Accounts': return { roles: ['super_admin', 'accounts'] };
    case 'Safety': return { roles: ['super_admin', 'safety'] };
    case 'Site Team':
      return { roles: ['super_admin', 'operation_manager', 'site_manager', 'site_supervisor', 'safety'], users: await usersByPosting(false) };
    case 'Head Office':
      return { roles: ['super_admin', 'hr', 'accounts', 'marketing'], users: await usersByPosting(true) };
    default: return {};
  }
}

const clip = (s: unknown, n: number) => {
  const text = String(s ?? '').trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

/** Publishing a notice, announcement, activity, training or celebration alerts its audience once in the ERP. */
async function announce(after: Doc, before: Doc | null) {
  if (after.status !== PUBLISHED || before?.status === PUBLISHED) return;
  const when = after.date ? ` · ${after.date}` : '';
  await notify({
    title: `${after.type}: ${after.title}`,
    message: clip(after.message, 400) || `${after.type}${when}`,
    category: 'Announcement',
    actor: after.owner || undefined,
    ...(await audienceFor(after.audience)),
  });
}

/** HR notices and engagement activities; see `announce` for how they reach employees. */
export const engagementRegister = defineRegister({
  ...engagementMeta,
  fields: engagementFields,
  hooks: { afterWrite: (after, before) => announce(after, before) },
});
