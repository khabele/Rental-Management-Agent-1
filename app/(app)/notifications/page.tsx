import { requireUser } from '@/lib/session.ts';
import { listNotifications } from '@/lib/compliance.ts';
import { Badge, Card, Empty, PageHeader } from '@/components/ui';
import { formatDateTime } from '@/lib/dates.ts';
import { markRead } from '../../actions/misc';

export const metadata = { title: 'Notifications' };

export default async function Notifications() {
  const { user } = await requireUser();
  const list = listNotifications(user.id, 100);
  return (
    <>
      <PageHeader title="Notifications" subtitle="Deadlines, approvals and items that need attention across your organisations."
        actions={list.some((n) => !n.read_at) && <form action={markRead}><button className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">Mark all as read</button></form>} />
      <Card>
        {list.length ? (
          <ul className="divide-y divide-slate-100">
            {list.map((n) => (
              <li key={n.id} className={`flex items-start gap-3 py-3 ${n.read_at ? 'opacity-60' : ''}`}>
                <Badge value={n.severity} />
                <div className="flex-1 text-sm">
                  <form action={markRead}>
                    <input type="hidden" name="id" value={n.id} /><input type="hidden" name="go" value={n.link ?? ''} />
                    <button className="text-left text-slate-800 hover:underline">{n.message}</button>
                  </form>
                  <div className="text-xs text-slate-500">{n.org_name ?? ''} · {formatDateTime(n.created_at)}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty>No notifications.</Empty>}
      </Card>
    </>
  );
}
