import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { getEntry, entryLines } from '@/lib/ledger.ts';
import { all, get } from '@/lib/db.ts';
import { ActionForm } from '@/components/ActionForm';
import { JournalEditor } from '@/components/Editors';
import { accountOptions } from '@/components/accounts';
import { Badge, Card, DL, Field, Input, Money, Notice, PageHeader, Table, Td, btnDanger, btnSecondary, link } from '@/components/ui';
import { formatDate, formatDateTime, todayISO } from '@/lib/dates.ts';
import { discardJournal, postJournal, reverseJournal, saveJournal } from '../../../actions/books';

export const metadata = { title: 'Journal entry' };

export default async function JournalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ edit?: string; from?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const a = await appContext();
  const e = getEntry(a.ctx, id);
  const lines = entryLines(a.ctx, id);
  const name = (uid: string | null) => (uid ? get<{ full_name: string }>('SELECT full_name FROM profiles WHERE id=?', uid)?.full_name ?? '—' : '—');
  const approvals = all<{ approver_id: string; approver_role: string; approved_at: string; comments: string | null }>("SELECT * FROM approval_records WHERE resource_type='journal_entry' AND resource_id=?", id);
  const linked = get<{ id: string; invoice_number: string }>('SELECT id, invoice_number FROM invoices WHERE journal_entry_id=?', id);
  const totalDr = lines.reduce((s, l) => s + l.debit, 0), totalCr = lines.reduce((s, l) => s + l.credit, 0);
  const editing = sp.edit === '1' && e.status === 'draft' && a.can('capture');

  return (
    <>
      <PageHeader title={`Journal #${e.entry_number}`} subtitle={<Link className={link} href="/journals">← Journals</Link>} actions={<Badge value={e.status} />} />
      {sp.from === 'document' && <Notice tone="ok">The document was recorded as this draft. Check it, then post it.</Notice>}
      {e.created_by_agent && <Notice tone="info">Prepared by the AI {e.created_by_agent} agent. Check the accounts and amounts before posting.</Notice>}
      {e.status === 'draft' && <Notice tone="warning">This is a draft. It is not in the books, the reports or the tax returns until it is posted.</Notice>}

      {editing ? (
        <Card title="Edit draft">
          <JournalEditor action={saveJournal} accounts={accountOptions(a.ctx)} id={e.id}
            initial={{ date: e.entry_date, description: e.description, lines: lines.map((l) => ({ account_id: l.account_id, debit: l.debit ? (l.debit / 100).toFixed(2) : '', credit: l.credit ? (l.credit / 100).toFixed(2) : '', description: l.description ?? '', tax_code: l.tax_code ?? '' })) }} />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card title={e.description} className="lg:col-span-2">
            <Table head={['Account', 'Note', 'VAT', 'Debit', 'Credit']}>
              {lines.map((l) => (
                <tr key={l.id}>
                  <Td><Link className={link} href={`/accounts/${l.account_id}`}>{l.account_code} {l.account_name}</Link></Td>
                  <Td>{l.description ?? ''}</Td><Td>{l.tax_code ?? ''}</Td>
                  <Td className="text-right">{l.debit ? <Money cents={l.debit} /> : ''}</Td><Td className="text-right">{l.credit ? <Money cents={l.credit} /> : ''}</Td>
                </tr>
              ))}
              <tr className="font-semibold"><Td>Total</Td><Td>{''}</Td><Td>{''}</Td><Td className="text-right"><Money cents={totalDr} /></Td><Td className="text-right"><Money cents={totalCr} /></Td></tr>
            </Table>
          </Card>
          <div className="space-y-6">
            <Card title="Details">
              <DL items={[
                ['Date', formatDate(e.entry_date)], ['Source', e.source], ['Prepared by', `${name(e.created_by)}${e.created_by_agent ? ` (AI ${e.created_by_agent})` : ''}`],
                ['Posted by', e.posted_at ? `${name(e.posted_by)}, ${formatDateTime(e.posted_at)}` : '—'],
                ...(linked ? [['Invoice', <Link key="i" className={link} href={`/invoices/${linked.id}`}>{linked.invoice_number}</Link>] as [string, React.ReactNode]] : []),
                ...(e.reverses_entry_id ? [['Reverses', <Link key="r" className={link} href={`/journals/${e.reverses_entry_id}`}>original entry</Link>] as [string, React.ReactNode]] : []),
                ...(e.reversed_by_entry_id ? [['Reversed by', <Link key="r" className={link} href={`/journals/${e.reversed_by_entry_id}`}>reversal entry</Link>] as [string, React.ReactNode]] : []),
              ]} />
              {approvals.map((ap, i) => <p key={i} className="mt-3 text-xs text-slate-500">Approved by {name(ap.approver_id)} ({ap.approver_role}) on {formatDateTime(ap.approved_at)}{ap.comments ? `: ${ap.comments}` : ''}</p>)}
            </Card>
            {e.status === 'draft' && (
              <Card title="Actions">
                {a.can('post') ? (
                  <ActionForm action={postJournal} submitLabel="Post to the ledger" grid={false}>
                    <input type="hidden" name="id" value={e.id} />
                    <Field label="Comment (optional)"><Input name="comments" /></Field>
                  </ActionForm>
                ) : <p className="text-sm text-slate-600">An owner or accountant must post this draft.</p>}
                {a.can('capture') && (
                  <div className="mt-4 flex gap-2 border-t border-slate-100 pt-4">
                    <Link className={btnSecondary} href={`/journals/${e.id}?edit=1`}>Edit</Link>
                    <ActionForm action={discardJournal} submitLabel="Discard draft" submitClass={btnDanger} confirm="Discard this draft? Linked invoices are voided.">
                      <input type="hidden" name="id" value={e.id} />
                    </ActionForm>
                  </div>
                )}
              </Card>
            )}
            {e.status === 'posted' && !e.reverses_entry_id && a.can('post') && (
              <Card title="Correct this entry">
                <p className="mb-3 text-sm text-slate-600">Posted entries are never edited. Reverse it, then capture the correct entry.</p>
                <ActionForm action={reverseJournal} submitLabel="Reverse entry" grid={false} confirm="Post a reversing entry?">
                  <input type="hidden" name="id" value={e.id} />
                  <div className="space-y-3">
                    <Field label="Reversal date"><Input type="date" name="date" defaultValue={todayISO() < e.entry_date ? e.entry_date : todayISO()} min={e.entry_date} required /></Field>
                    <Field label="Reason"><Input name="reason" required /></Field>
                  </div>
                </ActionForm>
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );
}
