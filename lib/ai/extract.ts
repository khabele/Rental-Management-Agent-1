// Document intelligence: reads an invoice, receipt, statement or tax certificate and returns structured fields.
// The model only extracts; nothing it returns is posted to the ledger without a person reviewing it.
import type Anthropic from '@anthropic-ai/sdk';
import { anthropic, FALLBACK, MODEL } from './client.ts';
import { DOCUMENT_TYPES } from '../constants.ts';

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const textField = { type: 'object', additionalProperties: false, required: ['value', 'confidence', 'page'],
  properties: { value: nullable({ type: 'string' }), confidence: { type: 'number' }, page: nullable({ type: 'integer' }) } };
const numField = { type: 'object', additionalProperties: false, required: ['value', 'confidence', 'page'],
  properties: { value: nullable({ type: 'number' }), confidence: { type: 'number' }, page: nullable({ type: 'integer' }) } };

const FIELD_NAMES_TEXT = ['supplier_name', 'supplier_vat_number', 'customer_name', 'customer_vat_number', 'invoice_number', 'invoice_date', 'due_date', 'description', 'payment_reference', 'tax_year'] as const;
const FIELD_NAMES_NUM = ['amount_excl_vat', 'vat_amount', 'total_amount'] as const;

export const EXTRACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['document_type', 'summary', 'overall_confidence', 'currency', 'fields', 'line_items', 'bank_transactions', 'certificate_amounts', 'tax_invoice_checks', 'missing_or_unclear'],
  properties: {
    document_type: { type: 'string', enum: Object.keys(DOCUMENT_TYPES) },
    summary: { type: 'string', description: 'One sentence describing the document.' },
    overall_confidence: { type: 'number', description: '0 to 1' },
    currency: nullable({ type: 'string' }),
    fields: {
      type: 'object', additionalProperties: false, required: [...FIELD_NAMES_TEXT, ...FIELD_NAMES_NUM],
      properties: Object.fromEntries([...FIELD_NAMES_TEXT.map((f) => [f, textField]), ...FIELD_NAMES_NUM.map((f) => [f, numField])]),
    },
    line_items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['description', 'amount_excl_vat', 'vat_amount', 'total', 'page'],
      properties: { description: { type: 'string' }, amount_excl_vat: nullable({ type: 'number' }), vat_amount: nullable({ type: 'number' }), total: nullable({ type: 'number' }), page: nullable({ type: 'integer' }) } } },
    bank_transactions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['date', 'description', 'reference', 'amount', 'balance'],
      properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, description: { type: 'string' }, reference: nullable({ type: 'string' }),
        amount: { type: 'number', description: 'positive for money in, negative for money out' }, balance: nullable({ type: 'number' }) } } },
    certificate_amounts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['code', 'label', 'amount'],
      properties: { code: nullable({ type: 'string', description: 'SARS source code e.g. 3601, 4102, 4005, 4006' }), label: { type: 'string' }, amount: { type: 'number' } } } },
    tax_invoice_checks: { type: 'object', additionalProperties: false, required: ['says_tax_invoice', 'has_supplier_vat_number', 'has_recipient_name', 'has_recipient_vat_number'],
      properties: { says_tax_invoice: { type: 'boolean' }, has_supplier_vat_number: { type: 'boolean' }, has_recipient_name: { type: 'boolean' }, has_recipient_vat_number: { type: 'boolean' } } },
    missing_or_unclear: { type: 'array', items: { type: 'string' } },
  },
} as const;

type TF = { value: string | null; confidence: number; page: number | null };
type NF = { value: number | null; confidence: number; page: number | null };
export type Extraction = {
  document_type: keyof typeof DOCUMENT_TYPES; summary: string; overall_confidence: number; currency: string | null;
  fields: Record<(typeof FIELD_NAMES_TEXT)[number], TF> & Record<(typeof FIELD_NAMES_NUM)[number], NF>;
  line_items: { description: string; amount_excl_vat: number | null; vat_amount: number | null; total: number | null; page: number | null }[];
  bank_transactions: { date: string; description: string; reference: string | null; amount: number; balance: number | null }[];
  certificate_amounts: { code: string | null; label: string; amount: number }[];
  tax_invoice_checks: { says_tax_invoice: boolean; has_supplier_vat_number: boolean; has_recipient_name: boolean; has_recipient_vat_number: boolean };
  missing_or_unclear: string[];
};

const SYSTEM = `You are the document intelligence component of TaxPilot SA, a South African bookkeeping and tax platform.
Extract information from one financial document exactly as printed. Rules:
- Never guess. If a value is not printed or not legible, return null with confidence 0 and name it in missing_or_unclear.
- confidence is your certainty (0–1) that the value is exactly right; page is the 1-based page where you read it.
- Dates as YYYY-MM-DD (South African documents usually print day first). Amounts as plain numbers in rands (e.g. 1234.5), no symbols.
- amount_excl_vat + vat_amount should equal total_amount; if the document only shows a VAT-inclusive total, give the total and the VAT if printed, else null.
- VAT numbers in South Africa have 10 digits starting with 4.
- Do not output identity numbers. Write bank or card account numbers only as their last 4 digits.
- For bank statements, list every transaction in bank_transactions with money in positive and money out negative.
- For IRP5/IT3(a), medical aid, retirement annuity, donation (s18A) or investment certificates, list the amounts in certificate_amounts with SARS source codes where printed, and put the year of assessment in tax_year.
- tax_invoice_checks: say whether the document is headed "Tax Invoice" and shows the supplier VAT number, the recipient's name and the recipient's VAT number (SARS requires recipient details on full tax invoices above R5 000).
Fill empty arrays when a section does not apply.`;

export async function extractDocument(input: { bytes: Buffer; mimeType: string; fileName: string; orgHint: string; typeHint?: string | null }): Promise<Extraction> {
  const data = input.bytes.toString('base64');
  const block: Anthropic.Beta.BetaContentBlockParam = input.mimeType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: input.mimeType as 'image/png' | 'image/jpeg', data } };
  const stream = anthropic().beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    system: SYSTEM,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: EXTRACTION_SCHEMA as unknown as Record<string, unknown> } },
    ...FALLBACK,
    messages: [{
      role: 'user',
      content: [
        block,
        { type: 'text', text: `File name: ${input.fileName}\nThe organisation that uploaded this is: ${input.orgHint}. Use this to tell a supplier invoice (they are the customer) from a customer invoice (they are the supplier).${input.typeHint ? `\nThe user says this is a: ${input.typeHint}.` : ''}\nExtract the document.` },
      ],
    }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('The AI declined to read this document.');
  if (msg.stop_reason === 'max_tokens') throw new Error('The document is too long to extract in one go. Split it into smaller files.');
  const text = msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text) as Extraction;
}
