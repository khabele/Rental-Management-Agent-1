import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listTransactions, suggestionsFor, reconciliationSummary, listReconciliations } from '@/lib/bank.ts';
import { ownedRow } from '@/lib/access.ts';
import type { BankAccount } from '@/lib/bank.ts';
import { ActionForm } from '@/components/ActionForm';
import { accountOptions } from '@/components/accounts';
import { VAT_CODES } from '@/components/vatCodes';
import { Badge, Card, Field, Input, Money, Notice, PageHeader, Select, Stat, Table, Td, Tabs, btnSmall, link } from '@/components/ui';
import { addMonths, formatDate, formatDateTime, todayISO } from '@/lib/dates.ts';
import { bankTxnAction, completeReconciliation } from '../../../actions/books';

export const metadata = { title: 'Bank account' };

export default async function BankAccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; as_at?: string; balance?: string; status?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const a = await appContext();
  const bank = ownedRow<BankAccount>('bank_accounts', id, a.org.id, 'Bank account');
  const tab = sp.tab ?? 'match';
  const tabs = [
    { key: 'match', label: 'To match', href: `/bank/${id}?tab=match` },
    { key: 'all', label: 'All transactions', href: `/bank/${id}?tab=all` },
    { key: 'reconcile', label: 'Reconcile', href: `/bank/${id}?tab=reconcile` },
  ];
  return (
    <>
      <PageHeader title={`${bank.bank_name} – ${bank.account_name}`} subtitle={<Link className={link} href="/bank">← Bank accounts</Link>} />
      <Tabs items={tabs} current={tab} />
      {tab === 'reconcile' ? <Reconcile id={id} asAt={sp.as_at} balance={sp.balance} /> : <Txns id={id} unmatchedOnly={tab === 'match'} />}
    </>
  );
}

async function Txns({ id, unmatchedOnly }: { id: string; unmatchedOnly: boolean }) {
  const a = await appContext();
  const rows = listTransactions(a.ctx, id, unmatchedOnly ? { status: 'unmatched' } : {});
  const accounts = accountOptions(a.ctx).filter((x) => !['bank', 'vat_input', 'vat_output', 'receivable', 'payable'].includes(x.subtype ?? ''));
  const vat = !!a.org.vat_number;
  const canEdit = a.can('capture');
  return (
    <Card>
      {unmatchedOnly && rows.length > 0 && <p className="mb-4 text-sm text-slate-600">Match each line to a posted entry, an open invoice, or create an entry for it. Exclude only lines that are not real transactions (e.g. a balance line), with a reason.</p>}
      <Table head={['Date', 'Description', 'Amount', 'Balance', 'Status', unmatchedOnly ? 'Match' : 'Entry']} empty={!rows.length}>
        {rows.slice(0, unmatchedOnly ? 60 : 500).map((t) => {
          const sug = unmatchedOnly && t.status === 'unmatched' && !t.pending_entry_id ? suggestionsFor(a.ctx, t.id) : null;
          return (
            <tr key={t.id} className="align-top">
              <Td>{formatDate(t.transaction_date)}</Td>
              <Td className="max-w-xs whitespace-normal">{t.description}{t.reference ? <span className="block text-xs text-slate-500">{t.reference}</span> : null}</Td>
              <Td className="text-right"><Money cents={t.amount} /></Td>
              <Td className="text-right"><Money cents={t.balance} /></Td>
              <Td><Badge value={t.pending_entry_id ? 'awaiting_post' : t.status} label={t.pending_entry_id ? 'awaiting posting' : undefined} /></Td>
              <Td className="min-w-[320px] whitespace-normal">
                {t.match_entry_id && <span>Matched to <Link className={link} href={`/journals/${t.match_entry_id}`}>#{t.match_entry_number}</Link> {canEdit && <ActionForm action={bankTxnAction} submitLabel="Unmatch" submitClass={btnSmall} inline><input type="hidden" name="op" value="unmatch" /><input type="hidden" name="txn" value={t.id} /></ActionForm>}</span>}
                {t.pending_entry_id && <span>Draft <Link className={link} href={`/journals/${t.pending_entry_id}`}>entry</Link> waiting to be posted.</span>}
                {t.status === 'excluded' && canEdit && <ActionForm action={bankTxnAction} submitLabel="Include again" submitClass={btnSmall} inline><input type="hidden" name="op" value="include" /><input type="hidden" name="txn" value={t.id} /></ActionForm>}
                {sug && canEdit && (
                  <div className="space-y-2">
                    {sug.ledger.slice(0, 3).map((c) => (
                      <ActionForm key={c.journal_line_id} action={bankTxnAction} submitLabel="Match" submitClass={btnSmall} inline>
                        <input type="hidden" name="op" value="confirm" /><input type="hidden" name="txn" value={t.id} /><input type="hidden" name="line" value={c.journal_line_id} />
                        <span className="text-xs">#{c.entry_number} {formatDate(c.entry_date)} {c.description} <span className="text-slate-500">({Math.round(c.score * 100)}% match)</span></span>
                      </ActionForm>
                    ))}
                    {sug.invoices.slice(0, 3).map((i) => (
                      <ActionForm key={i.id} action={bankTxnAction} submitLabel="Pay invoice" submitClass={btnSmall} inline>
                        <input type="hidden" name="op" value="invoice" /><input type="hidden" name="txn" value={t.id} /><input type="hidden" name="invoice_id" value={i.id} />
                        <span className="text-xs">Invoice {i.invoice_number} – {i.party}</span>
                      </ActionForm>
                    ))}
                    <details>
                      <summary className="cursor-pointer text-xs text-forest-700">Create an entry{sug.account ? ` (suggested: ${sug.account.account_code} ${sug.account.account_name})` : ''}</summary>
                      <ActionForm action={bankTxnAction} submitLabel="Create draft" submitClass={btnSmall} inline className="mt-2">
                        <input type="hidden" name="op" value="categorise" /><input type="hidden" name="txn" value={t.id} />
                        <Select name="account_id" defaultValue={sug.account?.account_id ?? ''} aria-label="Account" required>
                          <option value="">Account…</option>{accounts.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
                        </Select>
                        {vat && <Select name="vat_code" defaultValue={sug.account?.vat_code ?? ''} aria-label="VAT code"><option value="">No VAT</option>{VAT_CODES.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</Select>}
                      </ActionForm>
                      {sug.account && <p className="mt-1 text-xs text-slate-500">{sug.account.basis}</p>}
                    </details>
                    <details>
                      <summary className="cursor-pointer text-xs text-slate-500">Exclude</summary>
                      <ActionForm action={bankTxnAction} submitLabel="Exclude" submitClass={btnSmall} inline className="mt-2">
                        <input type="hidden" name="op" value="exclude" /><input type="hidden" name="txn" value={t.id} />
                        <Input name="reason" placeholder="Reason, e.g. opening balance line" required />
                      </ActionForm>
                    </details>
                  </div>
                )}
              </Td>
            </tr>
          );
        })}
      </Table>
      {unmatchedOnly && rows.length > 60 && <p className="mt-3 text-sm text-slate-500">Showing the first 60 of {rows.length}.</p>}
    </Card>
  );
}

async function Reconcile({ id, asAt: asAtParam, balance }: { id: string; asAt?: string; balance?: string }) {
  const a = await appContext();
  const asAt = asAtParam ?? todayISO();
  const stmt = balance != null && balance !== '' ? Math.round(Number(balance.replace(/[ ,R]/g, '')) * 100) : null;
  const r = reconciliationSummary(a.ctx, id, asAt, Number.isFinite(stmt) ? stmt : null);
  const history = listReconciliations(a.ctx, id);
  const last = history[0];
  return (
    <div className="space-y-6">
      <Card title="Reconcile to the bank statement">
        <form className="flex flex-wrap items-end gap-3" action={`/bank/${id}`}>
          <input type="hidden" name="tab" value="reconcile" />
          <Field label="Statement date"><Input type="date" name="as_at" defaultValue={asAt} /></Field>
          <Field label="Closing balance on the statement (R)"><Input name="balance" inputMode="decimal" defaultValue={balance ?? (r.statementBalance != null ? (r.statementBalance / 100).toFixed(2) : '')} /></Field>
          <button className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm">Check</button>
        </form>
        {r.statementBalanceDate && !balance && <p className="mt-2 text-xs text-slate-500">Pre-filled from the last imported statement line with a balance ({formatDate(r.statementBalanceDate)}).</p>}
        <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Statement balance" value={<Money cents={r.statementBalance} />} />
          <Stat label="Ledger balance" value={<Money cents={r.ledgerBalance} />} />
          <Stat label="Explained by listed items" value={<Money cents={r.sumBank - r.sumLedger} />} />
          <Stat label="Unexplained difference" value={<Money cents={r.unexplained} />} tone={r.unexplained === 0 ? 'green' : 'red'} />
        </div>
        {r.unexplained != null && r.unexplained !== 0 && (
          <Notice tone="error">There is an unexplained difference. Look for missing statement imports, entries posted to the wrong account or date, or a wrong closing balance. TaxPilot will not post an adjustment to force a balance.</Notice>
        )}
        {r.unexplained === 0 && a.can('capture') && (
          <ActionForm action={completeReconciliation} submitLabel="Complete reconciliation" inline className="mt-4">
            <input type="hidden" name="bank_account_id" value={id} /><input type="hidden" name="as_at" value={asAt} />
            <input type="hidden" name="statement_balance" value={((r.statementBalance ?? 0) / 100).toFixed(2)} />
            <Field label="Period from"><Input type="date" name="from" defaultValue={last ? last.period_end : addMonths(asAt, -1)} /></Field>
          </ActionForm>
        )}
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`On the statement, not in the books (${r.unmatchedBank.length})`}>
          <Table head={['Date', 'Description', 'Amount']} empty={!r.unmatchedBank.length}>
            {r.unmatchedBank.map((t) => <tr key={t.id}><Td>{formatDate(t.transaction_date)}</Td><Td className="whitespace-normal">{t.description}</Td><Td className="text-right"><Money cents={t.amount} /></Td></tr>)}
          </Table>
        </Card>
        <Card title={`In the books, not on the statement (${r.unmatchedLedger.length})`}>
          <Table head={['Date', 'Entry', 'Amount']} empty={!r.unmatchedLedger.length}>
            {r.unmatchedLedger.map((l) => <tr key={l.id}><Td>{formatDate(l.entry_date)}</Td><Td className="whitespace-normal"><Link className={link} href={`/journals/${l.entry_id}`}>#{l.entry_number}</Link> {l.description}</Td><Td className="text-right"><Money cents={l.amount} /></Td></tr>)}
          </Table>
        </Card>
      </div>
      <Card title="Completed reconciliations">
        <Table head={['Period', 'Statement balance', 'Ledger balance', 'By', 'When']} empty={!history.length}>
          {history.map((h) => <tr key={h.id}><Td>{formatDate(h.period_start)} – {formatDate(h.period_end)}</Td><Td className="text-right"><Money cents={h.statement_closing_balance} /></Td><Td className="text-right"><Money cents={h.ledger_balance} /></Td><Td>{h.completed_by_name}</Td><Td>{formatDateTime(h.completed_at)}</Td></tr>)}
        </Table>
      </Card>
    </div>
  );
}
