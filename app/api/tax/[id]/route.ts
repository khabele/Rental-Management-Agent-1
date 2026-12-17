import { appContext } from '@/lib/session.ts';
import { scheduleRows } from '@/lib/tax/returns.ts';
import { requireAccess } from '@/lib/access.ts';
import { writeXlsx, type Cell } from '@/lib/sheets.ts';
import { RETURN_TYPES, RETURN_STATUSES } from '@/lib/constants.ts';
import { UserError } from '@/lib/db.ts';
import { INPUT_LABELS, COUNT_KEYS } from '@/components/taxLabels';

/** SARS-ready working paper for a return: return fields, calculation steps, inputs and sources. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await appContext();
  try {
    requireAccess(a.ctx, 'export');
    const { org, detail: d } = scheduleRows(a.ctx, id);
    const c = d.calc?.results;
    const head: Cell[][] = [[`${RETURN_TYPES[d.ret.tax_type].name} – ${d.ret.tax_period}`], [`${org.name}${org.tax_reference ? ` · tax ref ${org.tax_reference}` : ''}${org.vat_number ? ` · VAT ${org.vat_number}` : ''}`],
      [`Status: ${RETURN_STATUSES[d.ret.status]} · Rule ${d.rule ? `${d.rule.tax_type} ${d.rule.tax_year ?? ''} v${d.rule.rule_version} (${d.rule.verification_status})` : '—'}${org.is_demo ? ' · DEMO DATA – NOT REAL' : ''}`], []];
    const fields: Cell[][] = [...head, ['Field', 'Description', 'Amount'], ...(c?.fields ?? []).map((f) => [f.code, f.label, f.amount]), [], ['', c && c.result < 0 ? 'Refundable' : 'Payable', c?.result ?? null]];
    const steps: Cell[][] = [...head, ['Step', 'Amount', 'Basis'], ...(c?.steps ?? []).map((s) => [s.label, s.amount, [s.note, s.ref].filter(Boolean).join(' · ')]),
      [], ['Warnings'], ...(c?.warnings ?? []).map((w) => [w]), [], ['Assumptions'], ...(c?.assumptions ?? []).map((w) => [w])];
    const sources = (d.inputs._sources ?? {}) as Record<string, string>;
    const inputs: Cell[][] = [...head, ['Input', 'Value', 'Source'], ...Object.entries(d.inputs).filter(([k, v]) => !k.startsWith('_') && k !== 'overrides' && (typeof v === 'number' || typeof v === 'boolean'))
      .map(([k, v]) => [INPUT_LABELS[k] ?? k, typeof v === 'boolean' ? (v ? 'Yes' : 'No') : COUNT_KEYS.has(k) ? (v as number) : (v as number) / 100, sources[k] ?? ''])];
    const bytes = writeXlsx([
      { name: 'Return fields', rows: fields, moneyCols: [2], boldRows: [0, head.length] },
      { name: 'Calculation', rows: steps, moneyCols: [1], boldRows: [0, head.length] },
      { name: 'Inputs', rows: inputs, moneyCols: [], boldRows: [0, head.length] },
    ]);
    const name = `${d.ret.tax_type}-${d.ret.tax_period}`.replace(/[^\w-]+/g, '-');
    return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` } });
  } catch (e) {
    return new Response(e instanceof UserError ? e.message : 'Export failed', { status: 400 });
  }
}
