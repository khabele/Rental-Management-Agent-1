import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { Card, PageHeader, link } from '@/components/ui';
import { InvoiceForm } from '@/components/Editors';
import { accountOptions } from '@/components/accounts';
import { createInvoice } from '../../../actions/books';

export const metadata = { title: 'New invoice' };

export default async function NewInvoice({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const a = await appContext();
  const { kind } = await searchParams;
  return (
    <>
      <PageHeader title="New invoice" subtitle={<Link className={link} href="/invoices">← Invoices</Link>} />
      <Card><InvoiceForm action={createInvoice} accounts={accountOptions(a.ctx)} vatRegistered={!!a.org.vat_number} defaultKind={kind === 'purchase' ? 'purchase' : 'sales'} /></Card>
    </>
  );
}
