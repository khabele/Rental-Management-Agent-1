import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { returnDetail, validate, DECLARATION } from '@/lib/tax/returns.ts';
import { ActionForm } from '@/components/ActionForm';
import { PrintButton } from '@/components/PrintButton';
import { Badge, Card, DL, Field, Input, Money, Notice, PageHeader, Select, Table, Td, Textarea, btnDanger, btnSecondary, link } from '@/components/ui';
import { RETURN_TYPES, RETURN_STATUSES } from '@/lib/constants.ts';
import { formatDate, formatDateTime, todayISO } from '@/lib/dates.ts';
import { INPUT_LABELS, BOOL_KEYS, COUNT_KEYS, HIDDEN_KEYS, editableKeys } from '@/components/taxLabels';
import * as T from '../../../actions/tax';

export const metadata = { title: 'Tax return' };

const STEPS = ['draft', 'awaiting_approval', 'approved', 'ready_for_submission', 'submitted', 'acknowledged'] as const;

export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await appContext();
  const d = returnDetail(a.ctx, id);
  const r = d.ret;
  const v = r.status === 'draft' || r.status === 'validation' ? validate(a.ctx, id) : d.validation;
  const calc = d.calc?.results;
  const editable = ['draft', 'validation'].includes(r.status) && a.can('prepare_tax');
  const sources = (d.inputs._sources ?? {}) as Record<string, string>;
  const notes = (d.inputs._notes ?? []) as string[];
  const overrides = (d.inputs.overrides ?? {}) as Record<string, unknown>;
  const ruleUnverified = d.rule && d.rule.verification_status !== 'verified';
  const stepIndex = STEPS.indexOf(r.status as (typeof STEPS)[number]);
  const pw = (
    <Field label="Your password" hint={a.stepUpFresh ? 'Not needed – confirmed in the last 15 minutes.' : 'Re-enter your password to confirm.'}>
      <Input type="password" name="password" autoComplete="current-password" />
    </Field>
  );

  return (
    <>
      <PageHeader title={`${RETURN_TYPES[r.tax_type].name}`} subtitle={<><Link className={link} href="/tax">← Tax returns</Link> · {a.org.name} · {r.tax_period} ({formatDate(r.period_start)} – {formatDate(r.period_end)})</>}
        actions={<div className="no-print flex gap-2">
          {a.can('export') && <a className="inline-flex rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" href={`/api/tax/${r.id}`}>Excel schedule</a>}
          <PrintButton />
        </div>} />

      <ol className="no-print mb-6 flex flex-wrap gap-1 text-xs">
        {STEPS.map((s, i) => (
          <li key={s} className={`rounded-full px-3 py-1 ${r.status === 'rejected' && i === 4 ? 'bg-red-100 text-red-800' : i < stepIndex ? 'bg-forest-100 text-forest-800' : i === stepIndex ? 'bg-forest-800 text-white' : 'bg-slate-100 text-slate-500'}`}>
            {i + 1}. {RETURN_STATUSES[s]}
          </li>
        ))}
        {r.status === 'rejected' && <li className="rounded-full bg-red-600 px-3 py-1 text-white">Rejected by SARS</li>}
      </ol>

      {a.org.is_demo ? <Notice tone="warning">Demo data – these are not real taxpayer figures.</Notice> : null}
      {ruleUnverified && <Notice tone="warning">The tax rule version used ({d.rule!.tax_type} {d.rule!.tax_year ?? ''} v{d.rule!.rule_version}) has not been verified by a tax practitioner. Treat the figures as provisional. <Link className="underline" href="/tax/rules">Review tax rules</Link></Notice>}
      {v && v.errors.length > 0 && <Notice tone="error"><div className="font-medium">Before this return can be approved</div><ul className="list-disc pl-5">{v.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></Notice>}
      {v && v.warnings.length > 0 && <Notice tone="warning"><div className="font-medium">Check</div><ul className="list-disc pl-5">{v.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul></Notice>}

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          {calc && (
            <Card title="Calculation">
              <div className="mb-4 rounded-lg bg-slate-50 p-4">
                <div className="text-sm text-slate-500">{calc.result < 0 ? 'Refundable by SARS' : 'Payable to SARS'}</div>
                <div className={`text-3xl font-semibold ${calc.result < 0 ? 'text-emerald-700' : 'text-slate-900'}`}><Money cents={Math.abs(calc.result)} /></div>
                <div className="mt-1 text-xs text-slate-500">Engine {d.calc!.engine_version} · rule {d.rule ? `${d.rule.tax_type} ${d.rule.tax_year ?? ''} v${d.rule.rule_version} (${d.rule.verification_status})` : '—'} · calculated {formatDateTime(d.calc!.created_at)}</div>
              </div>
              <h3 className="mb-2 text-sm font-semibold text-slate-700">Working</h3>
              <Table head={['Step', 'Amount', 'Basis']}>
                {calc.steps.map((s, i) => (
                  <tr key={i}><Td className="whitespace-normal">{s.label}</Td><Td className="text-right"><Money cents={s.amount} /></Td><Td className="whitespace-normal text-xs text-slate-500">{[s.note, s.ref].filter(Boolean).join(' · ')}</Td></tr>
                ))}
              </Table>
              {calc.fields.length > 0 && (
                <>
                  <h3 className="mb-2 mt-6 text-sm font-semibold text-slate-700">Return fields (copy to eFiling)</h3>
                  <Table head={['Field', 'Description', 'Amount']}>
                    {calc.fields.map((f) => <tr key={f.code}><Td className="font-mono">{f.code}</Td><Td className="whitespace-normal">{f.label}</Td><Td className="text-right"><Money cents={f.amount} /></Td></tr>)}
                  </Table>
                </>
              )}
              {calc.warnings.length > 0 && <div className="mt-4"><Notice tone="warning"><ul className="list-disc pl-5">{calc.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Notice></div>}
              {calc.assumptions.length > 0 && <div className="mt-2 text-xs text-slate-500"><div className="font-medium">Assumptions</div><ul className="list-disc pl-5">{calc.assumptions.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
            </Card>
          )}

          <Card title="Inputs and where they come from">
            {notes.length > 0 && <Notice tone="info"><ul className="list-disc pl-5">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul></Notice>}
            {!!d.inputs.by_code && <ByCode byCode={d.inputs.by_code as Record<string, { net: number; vat: number; count: number }>} />}
            {editable ? (
              <ActionForm action={T.saveInputs} submitLabel="Save and recalculate" grid={false}>
                <input type="hidden" name="id" value={r.id} />
                <div className="divide-y divide-slate-100">
                  {editableKeys(d.inputs).map((k) => (
                    <div key={k} className="grid items-center gap-2 py-2 sm:grid-cols-[1fr_200px]">
                      <label htmlFor={`in_${k}`} className="text-sm">
                        <span className="font-medium text-slate-800">{INPUT_LABELS[k] ?? k.replace(/_/g, ' ')}</span>
                        {k in overrides && <span className="ml-2 rounded bg-orange-50 px-1.5 text-xs text-orange-800">entered by you</span>}
                        {sources[k] && <span className="block text-xs text-slate-500">{sources[k]}</span>}
                      </label>
                      {BOOL_KEYS.has(k)
                        ? <input id={`in_${k}`} type="checkbox" name={`in_${k}`} defaultChecked={!!d.inputs[k]} className="justify-self-start sm:justify-self-end" />
                        : <Input id={`in_${k}`} name={`in_${k}`} inputMode={COUNT_KEYS.has(k) ? 'numeric' : 'decimal'} className="text-right"
                            defaultValue={d.inputs[k] == null ? '' : COUNT_KEYS.has(k) ? String(d.inputs[k]) : ((d.inputs[k] as number) / 100).toFixed(2)} />}
                    </div>
                  ))}
                </div>
                <label className="mt-4 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm">
                  <input type="checkbox" name="confirmed" defaultChecked={!!d.inputs.confirmed} className="mt-1" />
                  <span>I have checked these inputs against the source documents and records.</span>
                </label>
              </ActionForm>
            ) : (
              <Table head={['Input', 'Value', 'Source']}>
                {Object.keys(d.inputs).filter((k) => !HIDDEN_KEYS.has(k) && (typeof d.inputs[k] !== 'object' || d.inputs[k] === null)).map((k) => (
                  <tr key={k}><Td className="whitespace-normal">{INPUT_LABELS[k] ?? k}</Td>
                    <Td className="text-right">{typeof d.inputs[k] === 'boolean' ? (d.inputs[k] ? 'Yes' : 'No') : COUNT_KEYS.has(k) || typeof d.inputs[k] !== 'number' ? String(d.inputs[k] ?? '—') : <Money cents={d.inputs[k] as number} />}</Td>
                    <Td className="whitespace-normal text-xs text-slate-500">{k in overrides ? 'Entered by user' : sources[k] ?? ''}</Td></tr>
                ))}
              </Table>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Status">
            <DL items={[
              ['Status', <Badge key="s" value={r.status} label={RETURN_STATUSES[r.status]} />],
              ['Due', d.deadline?.due_date ? formatDate(d.deadline.due_date) : 'Check SARS'],
              ['Due date basis', <span key="b" className="text-xs">{d.deadline?.basis ?? '—'}</span>],
            ]} />
          </Card>
          <Workflow r={r} d={d} v={v} pw={pw} />
          <History d={d} />
        </div>
      </div>
    </>
  );

  async function Workflow({ r, d, v, pw }: { r: typeof d.ret; d: ReturnType<typeof returnDetail>; v: ReturnType<typeof validate> | null; pw: React.ReactNode }) {
    const hidden = <input type="hidden" name="id" value={r.id} />;
    const canFix = a.can('prepare_tax') && ['awaiting_approval', 'approved', 'ready_for_submission', 'rejected'].includes(r.status);
    return (
      <Card title="Next step">
        {(r.status === 'draft' || r.status === 'validation') && (a.can('prepare_tax') ? (
          <div className="space-y-4">
            <ActionForm action={T.sendForApproval} submitLabel="Send for approval" grid={false}>{hidden}
              {!!v?.errors.length && <p className="mb-2 text-sm text-red-700">Fix the items above first.</p>}
            </ActionForm>
            <ActionForm action={T.refreshReturn} submitLabel="Refresh figures from records" submitClass={btnSecondary} grid={false}>{hidden}</ActionForm>
          </div>
        ) : <p className="text-sm text-slate-600">Being prepared.</p>)}

        {r.status === 'awaiting_approval' && (a.can('approve_tax') ? (
          <ActionForm action={T.approveReturn} submitLabel="Record decision" grid={false}>
            {hidden}
            <div className="space-y-3">
              <Field label="Decision"><Select name="decision"><option value="approved">Approve</option><option value="rejected">Send back for changes</option></Select></Field>
              <Field label="Comments"><Textarea name="comments" /></Field>
              <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm"><input type="checkbox" name="declaration" className="mt-1" /><span>{DECLARATION}</span></label>
              {pw}
            </div>
          </ActionForm>
        ) : <p className="text-sm text-slate-600">Waiting for the taxpayer or a registered tax practitioner to approve.</p>)}

        {r.status === 'approved' && (a.can('submit_tax') ? (
          <ActionForm action={T.markReady} submitLabel="Final checks – ready for submission" grid={false}>{hidden}
            <p className="mb-2 text-sm text-slate-600">Checks that the figures have not changed since approval.</p>
          </ActionForm>
        ) : <p className="text-sm text-slate-600">Approved. Waiting for someone with submission rights.</p>)}

        {r.status === 'ready_for_submission' && (a.can('submit_tax') ? (
          <div>
            <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-slate-700">
              <li>Log in to SARS eFiling yourself (TaxPilot never does this).</li>
              <li>Open the {r.tax_type} for {r.tax_period} and enter the return fields shown here.</li>
              <li>Submit on eFiling, then record the submission below.</li>
            </ol>
            <ActionForm action={T.recordSubmission} submitLabel="Record submission" grid={false}>
              {hidden}
              <div className="space-y-3">
                <Field label="Submitted via"><Select name="method"><option value="efiling_manual">SARS eFiling (by me / my practitioner)</option><option value="branch">SARS branch</option></Select></Field>
                <Field label="eFiling reference (optional)"><Input name="reference" /></Field>
                <Field label="Date submitted"><Input type="date" name="date" defaultValue={todayISO()} /></Field>
                {pw}
              </div>
            </ActionForm>
          </div>
        ) : <p className="text-sm text-slate-600">Ready to be filed on eFiling by an authorised person.</p>)}

        {r.status === 'submitted' && (a.can('submit_tax') ? (
          <ActionForm action={T.recordResponse} submitLabel="Record SARS response" grid={false}>
            {hidden}
            <p className="mb-3 text-sm text-slate-600">Submitted. It is not complete until SARS acknowledges it.</p>
            <div className="space-y-3">
              <Field label="Outcome"><Select name="outcome"><option value="acknowledged">Acknowledged / accepted</option><option value="rejected">Rejected</option></Select></Field>
              <Field label="SARS reference"><Input name="reference" /></Field>
              <Field label="Details (required if rejected)"><Textarea name="details" /></Field>
            </div>
          </ActionForm>
        ) : <p className="text-sm text-slate-600">Submitted – waiting for SARS.</p>)}

        {(r.status === 'acknowledged' || r.status === 'submitted') && a.can('submit_tax') && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="mb-2 text-sm font-semibold">Record the SARS assessment</h3>
            <ActionForm action={T.recordAssessment} submitLabel="Record assessment" grid={false}>
              {hidden}
              <div className="space-y-3">
                <Field label="Assessed amount (R)" hint="Payable positive, refund negative"><Input name="amount" inputMode="decimal" /></Field>
                <Field label="Assessment date"><Input type="date" name="date" defaultValue={todayISO()} /></Field>
                <Field label="Reference"><Input name="reference" /></Field>
              </div>
            </ActionForm>
          </div>
        )}
        {['approved', 'ready_for_submission', 'submitted', 'acknowledged'].includes(r.status) && a.can('capture') && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="mb-2 text-sm font-semibold">Record a payment to SARS</h3>
            <ActionForm action={T.recordTaxPayment} submitLabel="Record payment" grid={false}>
              {hidden}<input type="hidden" name="tax_type" value={r.tax_type} />
              <div className="space-y-3">
                <Field label="Amount (R)"><Input name="amount" inputMode="decimal" /></Field>
                <Field label="Date"><Input type="date" name="date" defaultValue={todayISO()} /></Field>
                <Field label="Payment reference (PRN)"><Input name="reference" /></Field>
              </div>
            </ActionForm>
          </div>
        )}
        {r.status === 'rejected' && <p className="mb-3 text-sm text-red-700">SARS rejected this return. Start a correction, fix the issues and send it for approval again.</p>}
        {canFix && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <ActionForm action={T.startCorrection} submitLabel={r.status === 'rejected' ? 'Start correction' : 'Withdraw and correct'} submitClass={r.status === 'rejected' ? undefined : btnDanger} grid={false}
              confirm="Return this to draft? Any approval will need to be given again.">{hidden}</ActionForm>
          </div>
        )}
      </Card>
    );
  }
}

function ByCode({ byCode }: { byCode: Record<string, { net: number; vat: number; count: number }> }) {
  const rows = Object.entries(byCode).filter(([, x]) => x.net || x.vat);
  if (!rows.length) return null;
  return (
    <div className="mb-4">
      <h3 className="mb-1 text-sm font-semibold text-slate-700">Posted transactions by VAT code</h3>
      <Table head={['VAT code', 'Value excl. VAT', 'VAT']}>
        {rows.map(([c, x]) => <tr key={c}><Td>{c}</Td><Td className="text-right"><Money cents={x.net} /></Td><Td className="text-right"><Money cents={x.vat} /></Td></tr>)}
      </Table>
    </div>
  );
}

function History({ d }: { d: ReturnType<typeof returnDetail> }) {
  const events = [
    ...d.approvals.map((x) => ({ at: x.approved_at, text: `${x.decision === 'approved' ? 'Approved' : 'Sent back'} by ${x.approver} (${x.approver_role})${x.comments ? `: ${x.comments}` : ''}` })),
    ...d.submissions.map((x) => ({ at: x.submitted_at, text: `${x.submission_status === 'submitted' ? `Submitted via ${x.submission_method === 'branch' ? 'SARS branch' : 'eFiling'}` : x.submission_status === 'acknowledged' ? 'Acknowledged by SARS' : 'Rejected by SARS'}${x.submission_reference ? ` – ref ${x.submission_reference}` : ''}${x.response ? `: ${x.response}` : ''} (recorded by ${x.submitted_by_name})` })),
    ...d.assessments.map((x) => ({ at: x.assessment_date, text: `Assessment ${x.assessment_reference ?? ''}: R ${(x.assessed_amount / 100).toFixed(2)} (${x.status})` })),
    ...d.payments.map((x) => ({ at: x.payment_date, text: `Payment R ${(x.amount / 100).toFixed(2)}${x.reference ? ` – ${x.reference}` : ''}` })),
  ].sort((p, q) => p.at.localeCompare(q.at));
  return (
    <Card title="History">
      {events.length ? <ul className="space-y-2 text-sm">{events.map((e, i) => <li key={i}><span className="text-xs text-slate-500">{formatDateTime(e.at)}</span><br />{e.text}</li>)}</ul>
        : <p className="text-sm text-slate-500">No approvals or submissions yet.</p>}
    </Card>
  );
}
