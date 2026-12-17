import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listBankAccounts, bankExceptions } from '@/lib/bank.ts';
import { listAccounts, balances } from '@/lib/ledger.ts';
import { ActionForm } from '@/components/ActionForm';
import { Card, Field, Input, Money, PageHeader, Table, Td, link, Notice } from '@/components/ui';
import { formatDate, todayISO } from '@/lib/dates.ts';
import { addBankAccount } from '../../actions/books';

export const metadata = { title: 'Bank' };

export default async function Bank() {
  const a = await appContext();
  const banks = listBankAccounts(a.ctx);
  const ex = bankExceptions(a.ctx);
  const linked = new Set(banks.map((b) => b.ledger_account_id));
  const all = listAccounts(a.ctx);
  const free = all.filter((x) => x.subtype === 'bank' && !linked.has(x.id));
  const used = new Set(all.map((x) => x.account_code));
  const suggested = free[0]?.account_code ?? ['1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', '1009'].find((c) => !used.has(c)) ?? '';
  const bal = new Map(balances(a.org.id, { to: todayISO() }).map((b) => [b.account_id, b.balance]));
  return (
    <>
      <PageHeader title="Bank & reconciliation" subtitle="Import statements under Documents, match each line to the books, and reconcile to the statement balance."
        actions={<Link className="inline-flex rounded-lg bg-forest-800 px-4 py-2 text-sm font-medium text-white hover:bg-forest-900" href="/documents">Import a statement</Link>} />
      <Card title="Bank accounts">
        <Table head={['Account', 'Number', 'Ledger account', 'Last transaction', 'To match', 'Ledger balance']} empty={!banks.length}>
          {banks.map((b) => (
            <tr key={b.id}>
              <Td><Link className={link} href={`/bank/${b.id}`}>{b.bank_name} – {b.account_name}</Link></Td>
              <Td>{b.masked_account_number ?? '—'}</Td><Td>{b.account_code}</Td><Td>{formatDate(b.last_date)}</Td>
              <Td>{b.unmatched ? <span className="font-medium text-orange-700">{b.unmatched}</span> : '0'}</Td>
              <Td className="text-right"><Money cents={bal.get(b.ledger_account_id) ?? 0} /></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {(ex.possibleDuplicates.length > 0 || ex.unusual.length > 0) && (
        <Card title="Exceptions to check" className="mt-6">
          {ex.possibleDuplicates.map((d) => <Notice key={d.a + d.b} tone="warning">Possible duplicate payment: “{d.description}” <Money cents={d.amount} /> on {formatDate(d.date_a)} and {formatDate(d.date_b)}.</Notice>)}
          {ex.unusual.map((t) => <Notice key={t.id} tone="info">Unusually large: “{t.description}” <Money cents={t.amount} /> on {formatDate(t.transaction_date)} (typical amount <Money cents={ex.medianAmount} />).</Notice>)}
        </Card>
      )}
      {a.can('manage_org') && (
        <Card title="Add a bank account" className="mt-6">
          <ActionForm action={addBankAccount} submitLabel="Add bank account">
            <Field label="Bank"><Input name="bank_name" placeholder="FNB, Standard Bank, Capitec…" required /></Field>
            <Field label="Account name"><Input name="account_name" placeholder="Business cheque" required /></Field>
            <Field label="Account number (optional)" hint="Only the last 4 digits are stored."><Input name="account_number" inputMode="numeric" autoComplete="off" /></Field>
            <Field label="Ledger account code" hint={`Use an existing unlinked bank account${free.length ? ` (${free.map((f) => f.account_code).join(', ')})` : ''} or a new code – it is created for you.`}>
              <Input name="ledger_code" defaultValue={suggested} inputMode="numeric" required />
            </Field>
            <Field label="Your password" hint={a.stepUpFresh ? 'Not needed – you confirmed it in the last 15 minutes.' : 'Banking details are sensitive. Re-enter your password to confirm.'}>
              <Input name="password" type="password" autoComplete="current-password" />
            </Field>
          </ActionForm>
        </Card>
      )}
    </>
  );
}
