// Document centre: secure upload, duplicate detection, extraction (AI or parser) and human review.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, tx, uuid, UPLOAD_DIR, UserError } from './db.ts';
import { audit } from './audit.ts';
import { ownedRow, requireAccess, type Ctx } from './access.ts';
import { ALLOWED_UPLOAD_TYPES, DOCUMENT_TYPES, MAX_UPLOAD_BYTES, PERSON_TYPES, type DocumentType } from './constants.ts';
import { getOrganisation, planFor } from './orgs.ts';
import { parseCSV, readXlsx } from './sheets.ts';
import { detectColumns, importTransactions, parseStatement, type ColumnMap, type ParsedTxn } from './bank.ts';
import { createExpense, createInvoice, type InvoiceLineInput } from './invoices.ts';
import { aiConfigured, friendlyAiError } from './ai/client.ts';
import { extractDocument, type Extraction } from './ai/extract.ts';
import { parseDate } from './dates.ts';

export type Doc = {
  id: string; organisation_id: string; document_type: DocumentType; original_name: string; mime_type: string; size_bytes: number; file_path: string;
  file_hash: string; uploaded_by: string | null; upload_date: string; processing_status: string; processing_error: string | null; tax_year: number | null;
};
export type ExtractionRow = { id: string; document_id: string; source: 'ai' | 'parser' | 'manual'; extracted_data: string; confidence_score: number | null; reviewed_data: string | null; reviewed_by: string | null; reviewed_at: string | null; created_at: string };

function sniff(ext: string, bytes: Buffer): boolean {
  const h = bytes.subarray(0, 8);
  switch (ext) {
    case 'pdf': return h.subarray(0, 5).toString() === '%PDF-';
    case 'png': return h.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'jpg': case 'jpeg': return h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff;
    case 'xlsx': return h[0] === 0x50 && h[1] === 0x4b;
    case 'xls': return h.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    case 'csv': return !bytes.subarray(0, 4096).includes(0);
  }
  return false;
}

export function uploadDocument(ctx: Ctx, input: { name: string; bytes: Buffer; typeHint?: string | null; taxYear?: number | null }): { id: string; duplicateOf?: string } {
  requireAccess(ctx, 'capture');
  const name = path.basename(input.name || 'document').replace(/[^\w.\- ()]/g, '_').slice(0, 150);
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mime = ALLOWED_UPLOAD_TYPES[ext];
  if (!mime) throw new UserError('Upload a PDF, JPG, PNG, CSV or Excel file.');
  if (!input.bytes.length) throw new UserError('The file is empty.');
  if (input.bytes.length > MAX_UPLOAD_BYTES) throw new UserError('Files must be smaller than 20 MB.');
  if (!sniff(ext, input.bytes)) throw new UserError(`The file's contents don't match its .${ext} extension.`);
  if (ext === 'xls') throw new UserError('Old .xls files are not supported. Open the file in Excel and save it as .xlsx or .csv.');
  const typeHint = input.typeHint && input.typeHint in DOCUMENT_TYPES ? (input.typeHint as DocumentType) : null;

  const hash = crypto.createHash('sha256').update(input.bytes).digest('hex');
  const dup = get<{ id: string }>('SELECT id FROM documents WHERE organisation_id=? AND file_hash=?', ctx.orgId, hash);
  if (dup) return { id: dup.id, duplicateOf: dup.id };

  const plan = planFor(ctx.orgId);
  if (plan.monthly_document_limit != null) {
    const n = get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE organisation_id=? AND upload_date >= strftime('%Y-%m-01','now')", ctx.orgId)!.n;
    if (n >= plan.monthly_document_limit) throw new UserError(`The ${plan.name} plan allows ${plan.monthly_document_limit} documents a month.`);
  }

  const id = uuid();
  const rel = path.join(/*turbopackIgnore: true*/ ctx.orgId, `${id}.${ext}`);
  fs.mkdirSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, ctx.orgId), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, rel), input.bytes, { mode: 0o600 });
  try {
    run(`INSERT INTO documents (id, organisation_id, document_type, original_name, mime_type, size_bytes, file_path, file_hash, uploaded_by, tax_year)
         VALUES (?,?,?,?,?,?,?,?,?,?)`, id, ctx.orgId, typeHint ?? 'unknown', name, mime, input.bytes.length, rel, hash, ctx.userId, input.taxYear ?? null);
  } catch (e) {
    fs.rmSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, rel), { force: true });
    throw e;
  }
  audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'document.uploaded', resourceType: 'document', resourceId: id, metadata: { name, size: input.bytes.length, hash } });

  // Spreadsheets are read deterministically as bank statements (no AI needed).
  if (ext === 'csv' || ext === 'xlsx') parseSpreadsheet(ctx, id);
  return { id };
}

function fileBytes(doc: Doc) {
  const full = path.resolve(/*turbopackIgnore: true*/ UPLOAD_DIR, doc.file_path);
  if (!full.startsWith(path.resolve(/*turbopackIgnore: true*/ UPLOAD_DIR) + path.sep)) throw new UserError('Invalid file path.');
  return fs.readFileSync(full);
}

export function readDocumentFile(ctx: Ctx, id: string) {
  requireAccess(ctx, 'view');
  const doc = ownedRow<Doc>('documents', id, ctx.orgId, 'Document');
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'document.viewed', resourceType: 'document', resourceId: id });
  return { doc, bytes: fileBytes(doc) };
}

export function spreadsheetRows(doc: Doc): string[][] {
  const bytes = fileBytes(doc);
  return doc.mime_type === 'text/csv' ? parseCSV(bytes.toString('utf8')) : readXlsx(new Uint8Array(bytes));
}

function parseSpreadsheet(ctx: Ctx, id: string) {
  const doc = ownedRow<Doc>('documents', id, ctx.orgId, 'Document');
  try {
    const rows = spreadsheetRows(doc);
    const map = detectColumns(rows);
    const parsed = map ? parseStatement(rows, map) : { txns: [], skipped: rows.length };
    saveExtraction(id, 'parser', { document_type: 'bank_statement', column_map: map, header: map && map.headerRow >= 0 ? rows[map.headerRow] : null, transactions: parsed.txns, skipped: parsed.skipped, preview: rows.slice(0, 8) }, map ? 0.9 : 0);
    run("UPDATE documents SET document_type='bank_statement', processing_status='needs_review', processing_error=? WHERE id=?",
      map ? null : 'Could not find the date and amount columns. Choose them below.', id);
  } catch (e) {
    run("UPDATE documents SET processing_status='failed', processing_error=? WHERE id=?", e instanceof Error ? e.message : 'Could not read the file.', id);
  }
}

/** Re-parse a spreadsheet with a column mapping chosen by the user. */
export function remapSpreadsheet(ctx: Ctx, id: string, map: ColumnMap) {
  requireAccess(ctx, 'capture');
  const doc = ownedRow<Doc>('documents', id, ctx.orgId, 'Document');
  const rows = spreadsheetRows(doc);
  const parsed = parseStatement(rows, map);
  saveExtraction(id, 'parser', { document_type: 'bank_statement', column_map: map, header: map.headerRow >= 0 ? rows[map.headerRow] : null, transactions: parsed.txns, skipped: parsed.skipped, preview: rows.slice(0, 8) }, 0.9);
  run("UPDATE documents SET processing_status='needs_review', processing_error=NULL WHERE id=?", id);
}

function saveExtraction(documentId: string, source: 'ai' | 'parser' | 'manual', data: unknown, confidence: number | null) {
  run('INSERT INTO document_extractions (id, document_id, source, extracted_data, confidence_score) VALUES (?,?,?,?,?)', uuid(), documentId, source, JSON.stringify(data), confidence);
}

export function canUseAi(orgId: string) {
  return aiConfigured() && getOrganisation(orgId).ai_document_consent === 1;
}

export async function extractWithAI(ctx: Ctx, id: string) {
  requireAccess(ctx, 'capture');
  const doc = ownedRow<Doc>('documents', id, ctx.orgId, 'Document');
  const org = getOrganisation(ctx.orgId);
  if (!aiConfigured()) throw new UserError('AI extraction is not set up (ANTHROPIC_API_KEY is missing). You can capture the details manually.');
  if (!org.ai_document_consent) throw new UserError('AI document processing is switched off for this organisation (Settings → Privacy). You can capture the details manually.');
  if (!['application/pdf', 'image/png', 'image/jpeg'].includes(doc.mime_type)) throw new UserError('AI extraction reads PDFs and photos. Spreadsheets are imported directly.');
  run("UPDATE documents SET processing_status='extracting', processing_error=NULL WHERE id=?", id);
  const task = uuid();
  run('INSERT INTO agent_tasks (id, organisation_id, user_id, agent, task_type, input_reference) VALUES (?,?,?,?,?,?)', task, ctx.orgId, ctx.userId, 'document', 'extract', id);
  try {
    const orgHint = PERSON_TYPES.includes(org.entity_type) ? 'an individual taxpayer (name withheld)' : `${org.name}${org.vat_number ? `, VAT ${org.vat_number}` : ''}`;
    const ex = await extractDocument({ bytes: fileBytes(doc), mimeType: doc.mime_type, fileName: doc.original_name, orgHint, typeHint: doc.document_type !== 'unknown' ? DOCUMENT_TYPES[doc.document_type] : null });
    const warnings = duplicateWarnings(ctx.orgId, ex);
    if (warnings.length) ex.missing_or_unclear.push(...warnings);
    tx(() => {
      saveExtraction(id, 'ai', ex, ex.overall_confidence);
      const year = Number(ex.fields.tax_year?.value) || null;
      run("UPDATE documents SET document_type=?, processing_status='needs_review', tax_year=COALESCE(tax_year, ?) WHERE id=?", ex.document_type, year, id);
      run("UPDATE agent_tasks SET status='completed', result=?, completed_at=? WHERE id=?", JSON.stringify({ type: ex.document_type, confidence: ex.overall_confidence }), new Date().toISOString(), task);
      audit({ orgId: ctx.orgId, userId: ctx.userId, actor: 'agent', action: 'document.extracted', resourceType: 'document', resourceId: id, metadata: { type: ex.document_type, confidence: ex.overall_confidence } });
    });
    return ex;
  } catch (e) {
    const msg = friendlyAiError(e);
    run("UPDATE documents SET processing_status='failed', processing_error=? WHERE id=?", msg, id);
    run("UPDATE agent_tasks SET status='failed', result=?, completed_at=? WHERE id=?", JSON.stringify({ error: msg }), new Date().toISOString(), task);
    throw new UserError(msg);
  }
}

function duplicateWarnings(orgId: string, ex: Extraction): string[] {
  const num = ex.fields.invoice_number?.value;
  if (!num) return [];
  const hit = get<{ invoice_number: string; invoice_date: string }>(
    `SELECT i.invoice_number, i.invoice_date FROM invoices i LEFT JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN customers c ON c.id=i.customer_id
      WHERE i.organisation_id=? AND i.invoice_number=? AND i.status!='void' AND (s.name=? COLLATE NOCASE OR c.name=? COLLATE NOCASE)`,
    orgId, num, ex.fields.supplier_name?.value ?? '', ex.fields.customer_name?.value ?? '');
  return hit ? [`Possible duplicate: invoice ${hit.invoice_number} dated ${hit.invoice_date} from this party is already recorded.`] : [];
}

export function listDocuments(ctx: Ctx, f: { status?: string; type?: string; q?: string } = {}) {
  requireAccess(ctx, 'view');
  const where = ['d.organisation_id=?'];
  const params: string[] = [ctx.orgId];
  if (f.status) { where.push('d.processing_status=?'); params.push(f.status); } else where.push("d.processing_status!='archived'");
  if (f.type) { where.push('d.document_type=?'); params.push(f.type); }
  if (f.q) { where.push('d.original_name LIKE ?'); params.push(`%${f.q}%`); }
  return all<Doc & { uploaded_by_name: string | null; confidence: number | null }>(
    `SELECT d.*, p.full_name AS uploaded_by_name,
            (SELECT confidence_score FROM document_extractions x WHERE x.document_id=d.id ORDER BY x.created_at DESC LIMIT 1) AS confidence
       FROM documents d LEFT JOIN profiles p ON p.id=d.uploaded_by WHERE ${where.join(' AND ')} ORDER BY d.upload_date DESC LIMIT 300`, ...params);
}

export function getDocument(ctx: Ctx, id: string) {
  requireAccess(ctx, 'view');
  const doc = ownedRow<Doc>('documents', id, ctx.orgId, 'Document');
  const extraction = get<ExtractionRow>('SELECT * FROM document_extractions WHERE document_id=? ORDER BY created_at DESC LIMIT 1', id) ?? null;
  const linked = {
    invoices: all<{ id: string; invoice_number: string; kind: string; status: string }>('SELECT id, invoice_number, kind, status FROM invoices WHERE document_id=? AND organisation_id=?', id, ctx.orgId),
    expenses: all<{ id: string; description: string; journal_entry_id: string }>('SELECT id, description, journal_entry_id FROM expenses WHERE document_id=? AND organisation_id=?', id, ctx.orgId),
    bankTxns: get<{ n: number }>('SELECT COUNT(*) AS n FROM bank_transactions WHERE document_id=?', id)!.n,
  };
  return { doc, extraction, linked };
}

// ---------------------------------------------------------------- review
export type ReviewInput =
  | { action: 'purchase_invoice' | 'sales_invoice'; party: string; partyVat: string; number: string; date: string; dueDate: string; lines: InvoiceLineInput[]; validTaxInvoice: boolean }
  | { action: 'expense'; supplier: string; supplierVat: string; date: string; description: string; account_id: string; paidFromAccountId: string; amountIncl: number; vatAmount: number | null; vatCode: string }
  | { action: 'bank_statement'; bankAccountId: string }
  | { action: 'certificate'; certificateType: string; taxYear: number; amounts: { code: string; label: string; amount: number }[] }
  | { action: 'archive'; note: string };

export function reviewDocument(ctx: Ctx, id: string, input: ReviewInput) {
  requireAccess(ctx, 'capture');
  const { doc, extraction } = getDocument(ctx, id);
  if (doc.processing_status === 'processed') throw new UserError('This document has already been processed.');
  return tx(() => {
    let result: Record<string, unknown> = {};
    let type: DocumentType = doc.document_type;
    switch (input.action) {
      case 'purchase_invoice':
      case 'sales_invoice': {
        const r = createInvoice(ctx, {
          kind: input.action === 'sales_invoice' ? 'sales' : 'purchase', party: input.party, partyVat: input.partyVat, number: input.number,
          date: input.date, dueDate: input.dueDate || null, lines: input.lines, documentId: id, validTaxInvoice: input.validTaxInvoice,
        });
        result = r;
        type = input.action === 'sales_invoice' ? 'customer_invoice' : 'supplier_invoice';
        break;
      }
      case 'expense':
        result = createExpense(ctx, { ...input, documentId: id });
        type = 'receipt';
        break;
      case 'bank_statement': {
        const data = extraction ? JSON.parse(extraction.extracted_data) : null;
        const txns: ParsedTxn[] = extraction?.source === 'parser'
          ? data.transactions
          : (data?.bank_transactions ?? []).map((t: Extraction['bank_transactions'][number]) => ({
              date: parseDate(t.date), description: t.description, reference: t.reference, amount: Math.round(t.amount * 100), balance: t.balance == null ? null : Math.round(t.balance * 100),
            })).filter((t: ParsedTxn) => t.date && t.amount);
        result = importTransactions(ctx, input.bankAccountId, txns, id);
        type = 'bank_statement';
        break;
      }
      case 'certificate':
        if (!(input.certificateType in DOCUMENT_TYPES)) throw new UserError('Choose the certificate type.');
        if (!Number.isInteger(input.taxYear) || input.taxYear < 2000) throw new UserError('Enter the year of assessment, e.g. 2026.');
        type = input.certificateType as DocumentType;
        run('UPDATE documents SET tax_year=? WHERE id=?', input.taxYear, id);
        result = { amounts: input.amounts.length };
        break;
      case 'archive':
        type = doc.document_type === 'unknown' ? 'other' : doc.document_type;
        break;
    }
    const reviewed = JSON.stringify(input);
    if (extraction) run('UPDATE document_extractions SET reviewed_data=?, reviewed_by=?, reviewed_at=? WHERE id=?', reviewed, ctx.userId, new Date().toISOString(), extraction.id);
    else run('INSERT INTO document_extractions (id, document_id, source, extracted_data, reviewed_data, reviewed_by, reviewed_at) VALUES (?,?,?,?,?,?,?)',
      uuid(), id, 'manual', '{}', reviewed, ctx.userId, new Date().toISOString());
    run("UPDATE documents SET processing_status=?, document_type=?, processing_error=NULL WHERE id=?", input.action === 'archive' ? 'archived' : 'processed', type, id);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'document.reviewed', resourceType: 'document', resourceId: id, metadata: { action: input.action, ...result } });
    return result;
  });
}

/** Reviewed tax certificates for a year of assessment (used to pre-fill ITR12). */
export function reviewedCertificates(orgId: string, taxYear: number) {
  return all<{ id: string; document_type: string; original_name: string; reviewed_data: string }>(
    `SELECT d.id, d.document_type, d.original_name, x.reviewed_data FROM documents d JOIN document_extractions x ON x.document_id=d.id AND x.reviewed_data IS NOT NULL
      WHERE d.organisation_id=? AND d.tax_year=? AND d.processing_status='processed'
        AND d.document_type IN ('irp5','medical_aid_certificate','retirement_annuity_certificate','donation_certificate','investment_certificate')`, orgId, taxYear)
    .map((r) => ({ ...r, data: JSON.parse(r.reviewed_data) as Extract<ReviewInput, { action: 'certificate' }> }));
}
