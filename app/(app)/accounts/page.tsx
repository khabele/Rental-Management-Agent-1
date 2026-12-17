import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listAccounts, balances, natural } from '@/lib/ledger.ts';
import { ActionForm } from '@/components/ActionForm';
import { Badge, Card, Field, Input, Money, PageHeader, Select, Table, Td, link } from '@/components/ui';
import { todayISO } from '@/lib/dates.ts';
import { createAccount } from '../../actions/books';
import { TREATMENTS } from '@/components/accounts';

export const metadata = { title: 'Chart of accounts' };
const TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;

export default async function Accounts() {
  const a = await appContext();
  const accts = listAccounts(a.ctx);
  const bal = new Map(balances(a.org.id, { to: todayISO() }).map((b) => [b.account_id, natural(b)]));
  return (
    <>
      <PageHeader title="Chart of accounts" subtitle="South African chart with income-tax treatment per account. Balances are from posted entries." />
      {a.can('post') && (
        <Card title="Add an account" className="mb-6">
          <ActionForm action={createAccount} submitLabel="Add account">
            <Field label="Code" hint="3–6 digits, in the range of its type (e.g. 6xxx expenses)"><Input name="code" required /></Field>
            <Field label="Name"><Input name="name" required /></Field>
            <Field label="Type"><Select name="type">{TYPES.map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}</Select></Field>
            <Field label="Income-tax treatment"><Select name="tax_treatment" defaultValue="review">{Object.entries(TREATMENTS).map(([k, v]) => <option key={k} value={k}>{v === '—' ? 'Not applicable' : v}</option>)}</Select></Field>
          </ActionForm>
        </Card>
      )}
      {TYPES.map((t) => (
        <Card key={t} title={t[0].toUpperCase() + t.slice(1) + (t === 'equity' ? '' : 's')} className="mb-6">
          <Table head={['Code', 'Name', 'Tax treatment', 'Status', 'Balance']}>
            {accts.filter((x) => x.account_type === t).map((x) => (
              <tr key={x.id} className={x.active ? '' : 'text-slate-400'}>
                <Td className="font-mono">{x.account_code}</Td>
                <Td><Link className={link} href={`/accounts/${x.id}`}>{x.account_name}</Link></Td>
                <Td>{TREATMENTS[x.tax_treatment] ?? x.tax_treatment}</Td>
                <Td>{x.active ? '' : <Badge value="ended" label="inactive" />}</Td>
                <Td className="text-right"><Money cents={bal.get(x.id) ?? 0} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
      ))}
    </>
  );
}
