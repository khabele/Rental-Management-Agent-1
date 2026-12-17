import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listDocuments, canUseAi } from '@/lib/documents.ts';
import { ActionForm } from '@/components/ActionForm';
import { Badge, Card, Field, Input, PageHeader, Select, Table, Td, Tabs, link, Notice } from '@/components/ui';
import { DOCUMENT_TYPES } from '@/lib/constants.ts';
import { formatDate, financialYearFor, todayISO } from '@/lib/dates.ts';
import { uploadDocuments } from '../../actions/books';

export const metadata = { title: 'Documents' };
const STATUS_LABEL: Record<string, string> = { uploaded: 'Uploaded', extracted: 'Read by AI', needs_review: 'Needs review', processed: 'Processed', archived: 'Archived', failed: 'Failed', extracting: 'Reading…' };

export default async function Documents({ searchParams }: { searchParams: Promise<{ status?: string; q?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  const status = sp.status ?? 'todo';
  const all = listDocuments(a.ctx, { q: sp.q, status: status === 'archived' ? 'archived' : undefined });
  const rows = all.filter((d) => status === 'all' || (status === 'todo' ? ['uploaded', 'extracted', 'extracting', 'needs_review', 'failed'].includes(d.processing_status) : d.processing_status === status));
  const todo = all.filter((d) => ['uploaded', 'extracted', 'needs_review', 'failed'].includes(d.processing_status)).length;
  return (
    <>
      <PageHeader title="Documents" subtitle="Invoices, receipts, bank statements and tax certificates. Every document is checked by a person before it reaches the books." />
      {a.can('capture') && (
        <Card title="Upload" className="mb-6">
          {!canUseAi(a.org.id) && <Notice tone="info">AI reading is off. PDFs and images are stored for manual capture; CSV and Excel bank statements are still read automatically. {a.can('manage_org') && <Link className={link} href="/settings?tab=privacy">Turn on AI processing</Link>}</Notice>}
          <ActionForm action={uploadDocuments} submitLabel="Upload" pendingLabel="Uploading…">
            <Field label="Files" hint="PDF, JPG, PNG, CSV or XLSX, up to 20 MB each. Up to 20 files at a time." wide>
              <input type="file" name="files" multiple accept=".pdf,.jpg,.jpeg,.png,.csv,.xlsx" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-forest-100 file:px-3 file:py-2 file:text-forest-900" required />
            </Field>
            <Field label="Document type (optional)">
              <Select name="type" defaultValue=""><option value="">Let TaxPilot work it out</option>{Object.entries(DOCUMENT_TYPES).filter(([k]) => k !== 'unknown').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
            </Field>
            <Field label="Tax year (for certificates, optional)"><Input name="tax_year" inputMode="numeric" placeholder={String(financialYearFor(todayISO(), 2).year)} /></Field>
          </ActionForm>
        </Card>
      )}
      <Tabs current={status} items={[
        { key: 'todo', label: `To review (${todo})`, href: '/documents?status=todo' },
        { key: 'processed', label: 'Processed', href: '/documents?status=processed' },
        { key: 'archived', label: 'Archived', href: '/documents?status=archived' },
        { key: 'all', label: 'All', href: '/documents?status=all' },
      ]} />
      <form className="mb-4 flex gap-2" action="/documents"><input type="hidden" name="status" value={status} /><Input name="q" defaultValue={sp.q} placeholder="Search by file name" /><button className="rounded-lg border border-slate-300 bg-white px-3 text-sm">Search</button></form>
      <Card>
        <Table head={['File', 'Type', 'Uploaded', 'By', 'Status', 'AI confidence']} empty={!rows.length}>
          {rows.map((d) => (
            <tr key={d.id}>
              <Td><Link className={link} href={`/documents/${d.id}`}>{d.original_name}</Link></Td>
              <Td>{DOCUMENT_TYPES[d.document_type]}</Td>
              <Td>{formatDate(d.upload_date)}</Td>
              <Td>{d.uploaded_by_name ?? '—'}</Td>
              <Td><Badge value={d.processing_status} label={STATUS_LABEL[d.processing_status]} /></Td>
              <Td>{d.confidence != null ? `${Math.round(d.confidence * 100)}%` : '—'}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
