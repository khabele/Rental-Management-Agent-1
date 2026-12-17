import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { Badge, Card, Empty, Money, Notice, PageHeader, Stat, Table, Td, link } from '@/components/ui';
import { MonthlyChart } from '@/components/MonthlyChart';
import { monthlyPerformance, cashBalance, incomeStatement } from '@/lib/reports.ts';
import { complianceChecks, listDeadlines, listRecommendations, syncRecommendations } from '@/lib/compliance.ts';
import { aged } from '@/lib/invoices.ts';
import { listReturns } from '@/lib/tax/returns.ts';
import { listClients } from '@/lib/orgs.ts';
import { resolveAccess } from '@/lib/access.ts';
import { RETURN_STATUSES } from '@/lib/constants.ts';
import { financialYearFor, formatDate, todayISO, daysBetween } from '@/lib/dates.ts';
import { aiConfigured } from '@/lib/ai/client.ts';
import { switchOrg } from '../../actions/auth';

export const metadata = { title: 'Dashboard' };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ verified?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  if (a.org.is_practice) return <PracticeDashboard />;
  const { ctx, org } = a;
  const today = todayISO();
  const fy = financialYearFor(today, org.financial_year_end_month);
  const pl = incomeStatement(ctx, fy.start, today);
  const cash = cashBalance(org.id, today);
  const ar = aged(ctx, 'sales').totals.total, ap = aged(ctx, 'purchase').totals.total;
  const checks = complianceChecks(ctx);
  const errors = checks.filter((c) => c.severity === 'error'), warnings = checks.filter((c) => c.severity === 'warning');
  const deadlines = listDeadlines(ctx, { from: today }).filter((d) => d.due_date && !['submitted', 'acknowledged', 'assessed'].includes(d.return_status ?? '')).slice(0, 6);
  syncRecommendations(ctx);
  const recs = listRecommendations(ctx).slice(0, 5);
  const returns = listReturns(ctx).filter((r) => !['acknowledged', 'assessed'].includes(r.status)).slice(0, 5);
  const health = errors.length ? 'red' : warnings.length ? 'amber' : 'green';

  return (
    <>
      <PageHeader title={org.name} subtitle={`Financial year ${fy.start} to ${fy.end} · ${formatDate(today)}`}
        actions={<><Link href="/documents" className="inline-flex items-center rounded-lg bg-forest-800 px-4 py-2 text-sm font-medium text-white hover:bg-forest-900">Upload documents</Link>
          <Link href="/assistant" className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Ask the AI</Link></>} />
      {sp.verified && <Notice tone="ok">Your email address is confirmed.</Notice>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Cash at bank" value={<Money cents={cash} />} href="/bank" tone={cash < 0 ? 'red' : 'slate'} />
        <Stat label="Revenue (year to date)" value={<Money cents={pl.revenue} />} href="/reports?type=pl" />
        <Stat label="Net profit (YTD)" value={<Money cents={pl.netProfit} />} tone={pl.netProfit < 0 ? 'red' : 'green'} href="/reports?type=pl" />
        <Stat label="Customers owe you" value={<Money cents={ar} />} href="/reports?type=ar" />
        <Stat label="You owe suppliers" value={<Money cents={ap} />} href="/reports?type=ap" />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card title="Income and expenses (last 12 months)" className="lg:col-span-2">
          <MonthlyChart rows={monthlyPerformance(ctx, 12)} />
          <p className="mt-2 text-xs text-slate-500">Posted entries only. Drafts are excluded until posted.</p>
        </Card>
        <Card title="Tax compliance" actions={<Link className={`text-sm ${link}`} href="/compliance">Details</Link>}>
          <div className="flex items-center gap-3">
            <span className={`h-3 w-3 rounded-full ${health === 'red' ? 'bg-red-600' : health === 'amber' ? 'bg-orange-500' : 'bg-emerald-600'}`} aria-hidden />
            <span className="font-medium">{health === 'red' ? 'Action needed' : health === 'amber' ? 'Some items need attention' : 'Up to date'}</span>
          </div>
          <p className="mt-1 text-sm text-slate-500">{errors.length} urgent · {warnings.length} to review</p>
          <ul className="mt-4 space-y-2 text-sm">
            {[...errors, ...warnings].slice(0, 6).map((c) => (
              <li key={c.key} className="flex gap-2">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${c.severity === 'error' ? 'bg-red-600' : 'bg-orange-500'}`} aria-hidden />
                <Link href={c.link} className="text-slate-700 hover:underline"><span className="sr-only">{c.severity}: </span>{c.message}</Link>
              </li>
            ))}
            {!errors.length && !warnings.length && <li className="text-slate-500">No open compliance issues.</li>}
          </ul>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card title="Upcoming SARS deadlines">
          {deadlines.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {deadlines.map((d) => {
                const days = daysBetween(today, d.due_date!);
                return (
                  <li key={d.id} className="flex items-center justify-between py-2">
                    <div>
                      <div className="font-medium">{d.tax_type} · {d.tax_period}</div>
                      <div className="text-xs text-slate-500">Due {formatDate(d.due_date)}</div>
                    </div>
                    <Badge value={days < 0 ? 'overdue' : days <= 14 ? 'due_soon' : 'upcoming'} label={days < 0 ? `${-days} days late` : `${days} days`} />
                  </li>
                );
              })}
            </ul>
          ) : <Empty>No deadlines in the next six months.</Empty>}
        </Card>
        <Card title="Returns in progress" actions={<Link className={`text-sm ${link}`} href="/tax">All returns</Link>}>
          {returns.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {returns.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2">
                  <Link href={`/tax/${r.id}`} className="hover:underline">{r.tax_type} · {r.tax_period}</Link>
                  <Badge value={r.status} label={RETURN_STATUSES[r.status]} />
                </li>
              ))}
            </ul>
          ) : <Empty>No returns in progress. <Link className={link} href="/tax">Prepare one</Link></Empty>}
        </Card>
        <Card title="AI insights" actions={<Link className={`text-sm ${link}`} href="/compliance#insights">All</Link>}>
          {!aiConfigured() && <p className="mb-2 text-xs text-slate-500">Computed from your records. Connect an AI key to chat about them.</p>}
          {recs.length ? (
            <ul className="space-y-3 text-sm">
              {recs.map((r) => (
                <li key={r.id}>
                  <Badge value={r.basis} />{' '}
                  {r.refs?.link ? <Link href={r.refs.link} className="text-slate-700 hover:underline">{r.recommendation}</Link> : r.recommendation}
                </li>
              ))}
            </ul>
          ) : <Empty>Nothing unusual found.</Empty>}
        </Card>
      </div>
    </>
  );
}

async function PracticeDashboard() {
  const a = await appContext();
  const clients = listClients(a.ctx);
  const rows = clients.map((c) => {
    const acc = resolveAccess(a.user.id, c.client_organisation_id);
    if (!acc) return { c, assigned: false as const };
    const ctx = { userId: a.user.id, orgId: c.client_organisation_id };
    const checks = complianceChecks(ctx);
    const next = listDeadlines(ctx, { from: todayISO() }).find((d) => d.due_date && !['submitted', 'acknowledged', 'assessed'].includes(d.return_status ?? ''));
    const awaiting = listReturns(ctx).filter((r) => r.status === 'awaiting_approval').length;
    return { c, assigned: true as const, errors: checks.filter((x) => x.severity === 'error').length, warnings: checks.filter((x) => x.severity === 'warning').length, next, awaiting };
  });
  return (
    <>
      <PageHeader title={a.org.name} subtitle="Client portfolio" actions={<Link href="/clients" className="inline-flex rounded-lg bg-forest-800 px-4 py-2 text-sm font-medium text-white hover:bg-forest-900">Clients & staff</Link>} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active clients" value={clients.length} />
        <Stat label="Assigned to you" value={rows.filter((r) => r.assigned).length} />
        <Stat label="Clients needing action" value={rows.filter((r) => r.assigned && r.errors > 0).length} tone="red" />
        <Stat label="Returns awaiting approval" value={rows.reduce((s, r) => s + (r.assigned ? r.awaiting : 0), 0)} tone="amber" />
      </div>
      <Card title="Clients" className="mt-6">
        {a.org.invite_code && <p className="mb-4 text-sm text-slate-600">Clients authorise your practice by entering the code <strong className="font-mono">{a.org.invite_code}</strong> under Settings → Practice access.</p>}
        <Table head={['Client', 'Type', 'Status', 'Next deadline', 'Awaiting approval', '']} empty={!rows.length}>
          {rows.map((r) => (
            <tr key={r.c.id}>
              <Td className="font-medium">{r.c.name}</Td>
              <Td>{r.c.entity_type.replace('_', ' ')}</Td>
              <Td>{!r.assigned ? <span className="text-slate-400">Not assigned to you</span> : r.errors ? <Badge value="error" label={`${r.errors} urgent`} /> : r.warnings ? <Badge value="warning" label={`${r.warnings} to review`} /> : <Badge value="ok" label="Up to date" />}</Td>
              <Td>{r.assigned && r.next ? `${r.next.tax_type} · ${formatDate(r.next.due_date)}` : '—'}</Td>
              <Td>{r.assigned ? r.awaiting : '—'}</Td>
              <Td>{r.assigned && <form action={switchOrg}><input type="hidden" name="org" value={r.c.client_organisation_id} /><button className={link}>Open</button></form>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
