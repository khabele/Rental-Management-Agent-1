import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listRuleVersions } from '@/lib/tax/returns.ts';
import { ENGINE_VERSION } from '@/lib/tax/engine.ts';
import { get } from '@/lib/db.ts';
import { ActionForm } from '@/components/ActionForm';
import { Badge, Card, Field, Input, Notice, PageHeader, Textarea, btnSecondary, link } from '@/components/ui';
import { formatDate, formatDateTime } from '@/lib/dates.ts';
import { newRuleVersion, supersede, verifyRule } from '../../../actions/tax';

export const metadata = { title: 'Tax rules' };

export default async function Rules() {
  const a = await appContext();
  const rules = listRuleVersions();
  const manager = a.admin || !!get("SELECT 1 FROM organisation_members WHERE user_id=? AND role='tax_practitioner' AND status='active'", a.user.id);
  return (
    <>
      <PageHeader title="Tax rules and rates" subtitle={<><Link className={link} href="/tax">← Tax returns</Link> · Tax engine version {ENGINE_VERSION}</>} />
      <Notice tone="warning">
        Rates, thresholds and rebates are stored as dated, versioned parameters – never hard-coded. The versions shipped with TaxPilot are marked <strong>unverified</strong>:
        a registered tax practitioner must check each against SARS publications before returns that use it can be approved. A version marked “placeholder” copies the previous year until the new figures are published.
      </Notice>
      {!manager && <p className="mb-4 text-sm text-slate-600">Only tax practitioners and platform administrators can verify or change rules.</p>}
      <div className="space-y-4">
        {rules.map((r) => (
          <Card key={r.id} title={<span>{r.tax_type}{r.tax_year ? ` ${r.tax_year}` : ''} · version {r.rule_version} <Badge value={r.verification_status} /></span>}>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-1 text-sm">
                <div>Effective {formatDate(r.effective_from)} – {r.effective_to ? formatDate(r.effective_to) : 'until replaced'}</div>
                {r.legislative_reference && <div className="text-slate-600">{r.legislative_reference}</div>}
                {r.source_url && <div><a className={link} href={r.source_url} target="_blank" rel="noopener noreferrer">{r.source_url}</a></div>}
                {r.notes && <p className="whitespace-pre-line text-xs text-slate-500">{r.notes}</p>}
                {r.verified_at && <div className="text-xs text-emerald-700">Verified by {r.verified_by_name} on {formatDateTime(r.verified_at)}</div>}
              </div>
              <details>
                <summary className="cursor-pointer text-sm text-forest-700">Parameters</summary>
                <pre className="mt-2 max-h-72 overflow-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(JSON.parse(r.parameters), null, 2)}</pre>
              </details>
            </div>
            {manager && r.verification_status !== 'superseded' && (
              <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 lg:grid-cols-2">
                {r.verification_status === 'unverified' ? (
                  <ActionForm action={verifyRule} submitLabel="Mark as verified" grid={false}>
                    <input type="hidden" name="id" value={r.id} />
                    <div className="space-y-3">
                      <Field label="Source checked" hint="e.g. SARS rates page, Budget 2026 tax tables, Act section"><Input name="note" required /></Field>
                      <Field label="Your password"><Input type="password" name="password" autoComplete="current-password" /></Field>
                    </div>
                  </ActionForm>
                ) : (
                  <ActionForm action={supersede} submitLabel="Supersede older versions" submitClass={btnSecondary} grid={false}><input type="hidden" name="id" value={r.id} /></ActionForm>
                )}
                <details>
                  <summary className="cursor-pointer text-sm text-forest-700">Create a new version from this one</summary>
                  <ActionForm action={newRuleVersion} submitLabel="Create unverified version" className="mt-3">
                    <input type="hidden" name="base" value={r.id} />
                    <Field label="Effective from"><Input type="date" name="from" defaultValue={r.effective_from} required /></Field>
                    <Field label="Effective to (optional)"><Input type="date" name="to" defaultValue={r.effective_to ?? ''} /></Field>
                    <Field label="Legislative reference"><Input name="reference" defaultValue={r.legislative_reference ?? ''} /></Field>
                    <Field label="Source URL"><Input name="url" defaultValue={r.source_url ?? ''} /></Field>
                    <Field label="Parameters (JSON, amounts in rand)" wide><Textarea name="parameters" rows={10} defaultValue={JSON.stringify(JSON.parse(r.parameters), null, 2)} className="font-mono" /></Field>
                    <Field label="What changed" wide><Input name="note" /></Field>
                    <Field label="Your password"><Input type="password" name="password" autoComplete="current-password" /></Field>
                  </ActionForm>
                </details>
              </div>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
