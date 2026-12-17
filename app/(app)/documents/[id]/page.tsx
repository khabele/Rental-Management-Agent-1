import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { getDocument, canUseAi } from '@/lib/documents.ts';
import { listAccounts } from '@/lib/ledger.ts';
import { listBankAccounts } from '@/lib/bank.ts';
import { ActionForm } from '@/components/ActionForm';
import { ReviewForm } from '@/components/Editors';
import { Badge, Card, DL, Field, Notice, PageHeader, Select, Money, link } from '@/components/ui';
import { DOCUMENT_TYPES } from '@/lib/constants.ts';
import { formatDateTime, financialYearFor, todayISO } from '@/lib/dates.ts';
import { aiConfigured } from '@/lib/ai/client.ts';
import { extractDocument, remapStatement, reviewDocument } from '../../../actions/books';

export const metadata = { title: 'Review document' };

const CERTS = ['irp5', 'medical_aid_certificate', 'retirement_annuity_certificate', 'donation_certificate', 'investment_certificate'] as const;

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await appContext();
  const { doc, extraction, linked } = getDocument(a.ctx, id);
  const data = extraction ? JSON.parse(extraction.extracted_data) : null;
  const isAi = extraction?.source === 'ai';
  const isSheet = doc.mime_type === 'text/csv' || doc.mime_type.includes('spreadsheet');
  const accounts = listAccounts(a.ctx, { activeOnly: true }).map((x) => ({ id: x.id, code: x.account_code, name: x.account_name, type: x.account_type, subtype: x.subtype }));
  const banks = listBankAccounts(a.ctx).map((b) => ({ id: b.id, name: `${b.bank_name} – ${b.account_name}${b.masked_account_number ? ` (${b.masked_account_number})` : ''}` }));
  const t = (isAi ? data.document_type : doc.document_type) as string;
  const defaultMode = isSheet || t === 'bank_statement' ? 'bank_statement' : t === 'customer_invoice' ? 'sales_invoice' : t === 'receipt' ? 'expense'
    : (CERTS as readonly string[]).includes(t) ? 'certificate' : t === 'supplier_invoice' ? 'purchase_invoice' : 'purchase_invoice';
  const done = ['processed', 'archived'].includes(doc.processing_status);
  const preview = doc.mime_type === 'application/pdf' ? 'pdf' : doc.mime_type.startsWith('image/') ? 'image' : null;

  return (
    <>
      <PageHeader title={doc.original_name} subtitle={<Link className={link} href="/documents">← Documents</Link>}
        actions={<a className="inline-flex rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm" href={`/api/documents/${doc.id}`} target="_blank" rel="noopener">Open original</a>} />
      {doc.processing_error && <Notice tone="error">{doc.processing_error}</Notice>}
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-6">
          <Card title="Details">
            <DL items={[
              ['Type', DOCUMENT_TYPES[doc.document_type]], ['Status', <Badge key="s" value={doc.processing_status} />],
              ['Uploaded', formatDateTime(doc.upload_date)], ['Size', `${(doc.size_bytes / 1024).toFixed(0)} KB`],
              ['Tax year', doc.tax_year ?? '—'], ['Fingerprint (SHA-256)', <span key="h" className="break-all font-mono text-xs">{doc.file_hash.slice(0, 24)}…</span>],
            ]} />
            {(linked.invoices.length > 0 || linked.expenses.length > 0 || linked.bankTxns > 0) && (
              <div className="mt-4 text-sm">
                <div className="font-medium">Linked records</div>
                <ul className="mt-1 list-disc pl-5">
                  {linked.invoices.map((i) => <li key={i.id}><Link className={link} href={`/invoices/${i.id}`}>{i.kind === 'sales' ? 'Sales' : 'Supplier'} invoice {i.invoice_number}</Link> ({i.status})</li>)}
                  {linked.expenses.map((e) => <li key={e.id}><Link className={link} href={`/journals/${e.journal_entry_id}`}>Expense: {e.description}</Link></li>)}
                  {linked.bankTxns > 0 && <li>{linked.bankTxns} bank transactions</li>}
                </ul>
              </div>
            )}
          </Card>
          {preview && (
            <Card title="Preview">
              {preview === 'pdf'
                ? <iframe src={`/api/documents/${doc.id}`} title="Document preview" className="h-[640px] w-full rounded border border-slate-200" />
                // eslint-disable-next-line @next/next/no-img-element
                : <img src={`/api/documents/${doc.id}`} alt={doc.original_name} className="max-h-[640px] w-full rounded border border-slate-200 object-contain" />}
            </Card>
          )}
          {isSheet && data && (
            <Card title="Bank statement columns">
              <p className="mb-3 text-sm text-slate-600">{data.transactions?.length ?? 0} transactions read{data.skipped ? `, ${data.skipped} rows skipped` : ''}. If dates or amounts look wrong, choose the columns.</p>
              {data.preview && (
                <div className="mb-4 overflow-x-auto"><table className="text-xs"><tbody>
                  {(data.preview as string[][]).slice(0, 6).map((r, i) => <tr key={i} className="border-b border-slate-100">{r.map((c, j) => <td key={j} className="px-2 py-1">{c}</td>)}</tr>)}
                </tbody></table></div>
              )}
              {a.can('capture') && !done && (
                <ActionForm action={remapStatement} submitLabel="Re-read with these columns">
                  <input type="hidden" name="id" value={doc.id} />
                  <input type="hidden" name="headerRow" value={data.column_map?.headerRow ?? 0} />
                  {(['date', 'description', 'amount', 'debit', 'credit', 'balance', 'reference'] as const).map((k) => (
                    <Field key={k} label={k[0].toUpperCase() + k.slice(1) + (['date', 'description'].includes(k) ? '' : ' (optional)')}>
                      <Select name={k} defaultValue={data.column_map?.[k] ?? ''}>
                        <option value="">—</option>
                        {((data.header ?? data.preview?.[0] ?? []) as string[]).map((h, i) => <option key={i} value={i}>Column {i + 1}: {h}</option>)}
                      </Select>
                    </Field>
                  ))}
                </ActionForm>
              )}
              {data.transactions?.length > 0 && (
                <div className="mt-4 max-h-72 overflow-y-auto"><table className="min-w-full text-xs"><tbody>
                  {(data.transactions as { date: string; description: string; amount: number }[]).slice(0, 100).map((t, i) => (
                    <tr key={i} className="border-b border-slate-100"><td className="px-2 py-1">{t.date}</td><td className="px-2 py-1">{t.description}</td><td className="num px-2 py-1"><Money cents={t.amount} /></td></tr>
                  ))}
                </tbody></table></div>
              )}
            </Card>
          )}
        </div>

        <div className="space-y-6">
          {isAi && (
            <Card title="What the AI read">
              <p className="text-sm text-slate-700">{data.summary}</p>
              <p className="mt-1 text-xs text-slate-500">Overall confidence {Math.round((data.overall_confidence ?? 0) * 100)}%. Check every value against the document.</p>
              {data.missing_or_unclear?.length > 0 && (
                <Notice tone="warning"><div className="font-medium">Missing or unclear</div><ul className="list-disc pl-5">{data.missing_or_unclear.map((m: string, i: number) => <li key={i}>{m}</li>)}</ul></Notice>
              )}
            </Card>
          )}
          {!done && a.can('capture') && !isAi && !isSheet && (
            <Card title="Read with AI">
              {canUseAi(a.org.id) ? (
                <ActionForm action={extractDocument} submitLabel="Read this document with AI" pendingLabel="Reading… (up to a minute)">
                  <input type="hidden" name="id" value={doc.id} />
                </ActionForm>
              ) : (
                <p className="text-sm text-slate-600">{aiConfigured() ? <>AI processing is switched off for this organisation. {a.can('manage_org') && <Link className={link} href="/settings?tab=privacy">Change in Settings</Link>}</> : 'AI is not configured on this server.'} Capture the details below by hand.</p>
              )}
            </Card>
          )}
          {!done && a.can('capture') ? (
            <Card title="Confirm and record">
              <ReviewForm action={reviewDocument} id={doc.id} accounts={accounts} banks={banks} vatRegistered={!!a.org.vat_number} defaultMode={defaultMode}
                ai={isAi ? { fields: data.fields, line_items: data.line_items, certificate_amounts: data.certificate_amounts, tax_invoice_checks: data.tax_invoice_checks } : null}
                certificateTypes={CERTS.map((c) => [c, DOCUMENT_TYPES[c]])} taxYear={doc.tax_year ?? financialYearFor(todayISO(), 2).year - 1} />
            </Card>
          ) : done ? <Notice tone="ok">This document has been {doc.processing_status}.</Notice> : null}
        </div>
      </div>
    </>
  );
}
