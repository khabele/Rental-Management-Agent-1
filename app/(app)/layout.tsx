import Link from 'next/link';
import { Sidebar, OrgSwitcher, type NavGroup } from '@/components/Nav';
import { appContext } from '@/lib/session.ts';
import { unreadCount, syncNotifications } from '@/lib/compliance.ts';
import { get } from '@/lib/db.ts';
import { logout, switchOrg } from '../actions/auth';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const a = await appContext();
  const { org, user, can } = a;
  if (!org.is_practice) await syncNotifications(a.ctx).catch((e) => console.error('notifications', e));
  const unread = unreadCount(user.id);
  const n = (sql: string) => get<{ n: number }>(sql, org.id)?.n ?? 0;
  const docsToReview = n("SELECT COUNT(*) AS n FROM documents WHERE organisation_id=? AND processing_status IN ('uploaded','extracted','needs_review')");
  const drafts = n("SELECT COUNT(*) AS n FROM journal_entries WHERE organisation_id=? AND status='draft'");
  const awaiting = n("SELECT COUNT(*) AS n FROM tax_returns WHERE organisation_id=? AND status IN ('awaiting_approval','approved','ready_for_submission')");

  const groups: NavGroup[] = org.is_practice
    ? [
        { items: [{ href: '/dashboard', label: 'Practice dashboard', icon: 'home' }, { href: '/clients', label: 'Clients & staff', icon: 'users' }] },
        { title: 'Admin', items: [{ href: '/audit', label: 'Audit trail', icon: 'clock' }, { href: '/settings', label: 'Settings', icon: 'gear' }] },
      ]
    : [
        { items: [
          { href: '/dashboard', label: 'Dashboard', icon: 'home' },
          { href: '/assistant', label: 'AI assistant', icon: 'chat' },
        ] },
        { title: 'Records', items: [
          { href: '/documents', label: 'Documents', icon: 'doc', badge: docsToReview },
          { href: '/invoices', label: 'Invoices', icon: 'invoice' },
          { href: '/journals', label: 'Journals', icon: 'book', badge: drafts },
          { href: '/accounts', label: 'Chart of accounts', icon: 'list' },
          { href: '/bank', label: 'Bank & reconciliation', icon: 'bank' },
          { href: '/assets', label: 'Fixed assets', icon: 'asset' },
        ] },
        { title: 'Reporting & tax', items: [
          { href: '/reports', label: 'Reports', icon: 'chart' },
          { href: '/tax', label: 'Tax returns', icon: 'tax', badge: awaiting },
          { href: '/compliance', label: 'Compliance', icon: 'check' },
        ] },
        { title: 'Admin', items: [
          ...(can('manage_org') ? [{ href: '/audit', label: 'Audit trail', icon: 'clock' }] : []),
          { href: '/settings', label: 'Settings', icon: 'gear' },
        ] },
      ];

  const header = <OrgSwitcher orgs={a.orgs} current={org.id} action={switchOrg} />;
  return (
    <div className="lg:flex">
      <Sidebar groups={groups} header={header} />
      <div className="min-w-0 flex-1">
        <header className="no-print flex items-center justify-end gap-3 border-b border-slate-200 bg-white px-4 py-2.5 sm:px-6">
          <Link href="/onboarding" className="hidden text-sm text-slate-500 hover:text-slate-800 sm:inline">+ Add organisation</Link>
          <Link href="/notifications" className="relative rounded-full p-2 text-slate-600 hover:bg-slate-100" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" /></svg>
            {unread > 0 && <span className="absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[11px] font-semibold leading-[18px] text-white">{unread > 99 ? '99+' : unread}</span>}
          </Link>
          <div className="text-right text-sm leading-tight">
            <div className="font-medium text-slate-800">{user.full_name}</div>
            <div className="text-xs text-slate-500">{a.access.roles.map((r) => r.replace('_', ' ')).join(', ')}{a.access.via === 'client' ? ' · via practice' : ''}</div>
          </div>
          <form action={logout}><button className="rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-50">Sign out</button></form>
        </header>
        {!!org.is_demo && (
          <div className="no-print border-b border-orange-200 bg-orange-50 px-6 py-2 text-sm text-orange-900">
            <strong>Demo environment.</strong> All figures in this organisation are made-up sample data, not real taxpayer records.
          </div>
        )}
        {!user.email_verified_at && (
          <div className="no-print border-b border-sky-200 bg-sky-50 px-6 py-2 text-sm text-sky-900">
            Confirm your email address to approve returns. <Link href="/settings?tab=profile" className="underline">Resend the link</Link>
          </div>
        )}
        <main className="mx-auto max-w-7xl p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
