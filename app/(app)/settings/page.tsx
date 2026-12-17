import { appContext } from '@/lib/session.ts';
import { all, get } from '@/lib/db.ts';
import * as orgs from '@/lib/orgs.ts';
import { PLANS, ROLES, ENTITY_TYPES } from '@/lib/constants.ts';
import { formatDate, formatDateTime } from '@/lib/dates.ts';
import { ActionForm } from '@/components/ActionForm';
import { OrgFields } from '@/components/OrgFields';
import { Badge, Card, DL, Field, Input, Notice, PageHeader, Select, Table, Tabs, Td, Textarea, btnSecondary, btnSmall } from '@/components/ui';
import {
  addMember, authorisePractice, changePassword, dataRequest, endEngagement, removeMember, saveConsent, saveOrganisation, savePractitioner, saveProfile, setPlan,
} from '@/app/actions/settings';
import { resendVerification } from '@/app/actions/auth';

export const metadata = { title: 'Settings' };

function PasswordField({ fresh, why }: { fresh: boolean; why: string }) {
  return (
    <Field label="Your password" hint={fresh ? 'Not needed – you confirmed it in the last 15 minutes.' : why}>
      <Input name="password" type="password" autoComplete="current-password" />
    </Field>
  );
}

export default async function Settings({ searchParams }: { searchParams: Promise<{ tab?: string; error?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  const manage = a.can('manage_org');
  const tabs = [
    { key: 'organisation', label: 'Organisation', href: '/settings' },
    { key: 'members', label: 'Team', href: '/settings?tab=members' },
    ...(!a.org.is_practice && manage ? [{ key: 'access', label: 'Accountant access', href: '/settings?tab=access' }] : []),
    { key: 'privacy', label: 'Privacy', href: '/settings?tab=privacy' },
    { key: 'plan', label: 'Plan', href: '/settings?tab=plan' },
    { key: 'profile', label: 'My profile', href: '/settings?tab=profile' },
  ];
  const tab = tabs.some((t) => t.key === sp.tab) ? sp.tab! : 'organisation';

  return (
    <>
      <PageHeader title="Settings" subtitle={a.org.name} />
      <Tabs items={tabs} current={tab} />
      {sp.error && <div className="mb-4"><Notice tone="error">{sp.error}</Notice></div>}
      {tab === 'organisation' && <OrganisationTab a={a} manage={manage} />}
      {tab === 'members' && <MembersTab a={a} manage={manage} />}
      {tab === 'access' && <AccessTab a={a} />}
      {tab === 'privacy' && <PrivacyTab a={a} manage={manage} />}
      {tab === 'plan' && <PlanTab a={a} manage={manage} />}
      {tab === 'profile' && <ProfileTab a={a} />}
    </>
  );
}

type A = Awaited<ReturnType<typeof appContext>>;

function OrganisationTab({ a, manage }: { a: A; manage: boolean }) {
  const o = a.org;
  if (!manage)
    return (
      <Card title="Organisation details">
        <DL items={[
          ['Name', o.name], ['Type', ENTITY_TYPES[o.entity_type]], ['Tax reference', o.tax_reference ?? '—'], ['VAT number', o.vat_number ?? '—'],
          ['PAYE reference', o.paye_reference ?? '—'], ['Financial year end (month)', String(o.financial_year_end_month)],
        ]} />
        <p className="mt-4 text-sm text-slate-500">Only the owner can change these details.</p>
      </Card>
    );
  return (
    <Card title="Organisation details">
      <ActionForm action={saveOrganisation} submitLabel="Save details">
        <OrgFields org={o} lockType />
        <PasswordField fresh={a.stepUpFresh} why="Only needed if you change a SARS reference (tax, VAT or PAYE)." />
      </ActionForm>
      <p className="mt-4 text-xs text-slate-500">
        SARS references are checked for format only. The entity type cannot change after setup because it decides which returns apply; create a new organisation instead.
      </p>
    </Card>
  );
}

function MembersTab({ a, manage }: { a: A; manage: boolean }) {
  const members = orgs.listMembers(a.ctx);
  const plan = orgs.planFor(a.org.id);
  const roles = Object.entries(ROLES).filter(([k]) => k !== 'individual');
  return (
    <>
      <Card title="People in this organisation" actions={<span className="text-xs text-slate-500">{plan.name} plan: {plan.max_members ?? 'unlimited'} user(s)</span>}>
        <Table head={['Name', 'Email', 'Role', '']} empty={!members.length}>
          {members.map((m) => (
            <tr key={m.id}>
              <Td>{m.full_name}{m.user_id === a.user.id && <span className="ml-1 text-xs text-slate-500">(you)</span>}</Td>
              <Td>{m.email}</Td>
              <Td>{ROLES[m.role]}</Td>
              <Td className="text-right">
                {manage && m.user_id !== a.user.id && (
                  <ActionForm action={removeMember} submitLabel="Remove" submitClass={btnSmall} grid={false} confirm={`Remove ${m.full_name} (${ROLES[m.role]})?`}>
                    <input type="hidden" name="id" value={m.id} />
                  </ActionForm>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {manage && (
        <Card title="Add a person" className="mt-6">
          <ActionForm action={addMember} submitLabel="Add">
            <Field label="Email" hint="They must already have a TaxPilot account."><Input name="email" type="email" required /></Field>
            <Field label="Role">
              <Select name="role" defaultValue="bookkeeper">{roles.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
            </Field>
          </ActionForm>
          <ul className="mt-4 space-y-1 text-xs text-slate-500">
            <li><b>Bookkeeper</b> – captures and drafts; cannot post journals or approve returns.</li>
            <li><b>Accountant</b> – posts journals and prepares returns; cannot approve returns.</li>
            <li><b>Tax practitioner</b> – prepares, approves and records submission of returns (needs a practitioner profile).</li>
            <li><b>Approver</b> – approves returns prepared by someone else. <b>Read-only</b> – views records and reports.</li>
          </ul>
        </Card>
      )}
    </>
  );
}

function AccessTab({ a }: { a: A }) {
  const practices = orgs.practicesForClient(a.ctx);
  return (
    <>
      <Card title="Practices that can see your records">
        {practices.length ? (
          <Table head={['Practice', 'Since', 'Assigned staff', '']}>
            {practices.map((p) => (
              <tr key={p.id}>
                <Td>{p.practice}</Td>
                <Td>{formatDate(p.authorised_at)}</Td>
                <Td className="text-xs">{p.staff ?? <span className="text-slate-500">Nobody assigned yet</span>}</Td>
                <Td className="text-right">
                  <ActionForm action={endEngagement} submitLabel="End access" submitClass={btnSmall} grid={false}
                    confirm={`End ${p.practice}'s access now? Their staff lose access immediately.`}>
                    <input type="hidden" name="id" value={p.id} />
                  </ActionForm>
                </Td>
              </tr>
            ))}
          </Table>
        ) : <p className="text-sm text-slate-500">No accounting practice has access to this organisation.</p>}
      </Card>
      <Card title="Give your accountant access" className="mt-6">
        <p className="mb-4 text-sm text-slate-600">
          Ask your accounting practice for their TaxPilot authorisation code. They can then assign named staff to your records, and every action they take is in your audit trail.
          You can end access at any time.
        </p>
        <ActionForm action={authorisePractice} submitLabel="Authorise practice" inline>
          <div className="w-60"><Input name="code" placeholder="TP-XXXXXXXXXX" required /></div>
        </ActionForm>
      </Card>
    </>
  );
}

function PrivacyTab({ a, manage }: { a: A; manage: boolean }) {
  const requests = all<{ id: string; kind: string; status: string; created_at: string }>(
    'SELECT id, kind, status, created_at FROM data_requests WHERE organisation_id=? ORDER BY created_at DESC', a.org.id);
  return (
    <>
      <Card title="AI processing of documents">
        <p className="mb-4 text-sm text-slate-600">
          When this is on, uploaded documents are sent to the AI model to read amounts, dates and suppliers. Identity and bank account numbers are masked before any record text is
          given to the assistant. When it is off, you capture document details by hand. The assistant never posts entries or approves returns either way.
        </p>
        {manage ? (
          <ActionForm action={saveConsent} submitLabel="Save">
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" name="consent" defaultChecked={!!a.org.ai_document_consent} className="h-4 w-4" />
              Allow AI processing of this organisation&apos;s documents
            </label>
          </ActionForm>
        ) : <Badge value={a.org.ai_document_consent ? 'active' : 'inactive'} label={a.org.ai_document_consent ? 'On' : 'Off'} />}
      </Card>
      {manage && (
        <Card title="Your POPIA rights" className="mt-6">
          <p className="mb-4 text-sm text-slate-600">Ask for a copy of the personal information we hold, a correction, or deletion. Records that tax law requires us to keep (generally five years) cannot be deleted early.</p>
          <ActionForm action={dataRequest} submitLabel="Log request">
            <Field label="Request">
              <Select name="kind"><option value="access">Access to my information</option><option value="correction">Correct my information</option><option value="deletion">Delete my information</option></Select>
            </Field>
            <Field label="Details (optional)" wide><Textarea name="details" rows={3} /></Field>
          </ActionForm>
          {!!requests.length && (
            <div className="mt-6">
              <Table head={['Logged', 'Request', 'Status']}>
                {requests.map((r) => <tr key={r.id}><Td>{formatDateTime(r.created_at)}</Td><Td className="capitalize">{r.kind}</Td><Td><Badge value={r.status} /></Td></tr>)}
              </Table>
            </div>
          )}
        </Card>
      )}
      <p className="mt-4 text-sm"><a className="text-forest-700 hover:underline" href="/privacy">Read the privacy notice</a></p>
    </>
  );
}

function PlanTab({ a, manage }: { a: A; manage: boolean }) {
  const used = get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE organisation_id=? AND upload_date >= date('now','start of month')", a.org.id)!.n;
  return (
    <>
      <Notice tone="info">Billing is not connected in this version: changing plan only changes limits. No payment is collected.</Notice>
      <p className="my-4 text-sm text-slate-600">Documents uploaded this month: <b>{used}</b>.</p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLANS.map((p) => {
          const current = p.code === a.org.plan_code;
          return (
            <div key={p.code} className={`rounded-xl border bg-white p-5 ${current ? 'border-forest-700 ring-1 ring-forest-700' : 'border-slate-200'}`}>
              <h3 className="font-semibold text-slate-900">{p.name}</h3>
              <p className="mb-3 text-sm text-slate-500">{p.price === 0 ? 'Free' : 'Pricing on request'}</p>
              <ul className="mb-4 space-y-1 text-sm text-slate-600">{p.features.map((f) => <li key={f}>✓ {f}</li>)}</ul>
              {current ? <Badge value="active" label="Current plan" /> : manage && (
                <ActionForm action={setPlan} submitLabel={`Switch to ${p.name}`} submitClass={btnSecondary} grid={false}>
                  <input type="hidden" name="plan" value={p.code} />
                </ActionForm>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function ProfileTab({ a }: { a: A }) {
  const u = a.user;
  const pp = get<{ practitioner_number: string | null; controlling_body: string | null; controlling_body_number: string | null; registration_status: string }>(
    'SELECT * FROM practitioner_profiles WHERE user_id=?', u.id);
  const isPractitioner = a.access.roles.includes('tax_practitioner') || !!pp;
  return (
    <>
      <Card title="My details">
        {!u.email_verified_at && (
          <div className="mb-4">
            <Notice tone="warning">Your email address ({u.email}) is not confirmed. You need a confirmed address to approve returns.</Notice>
            <div className="mt-2"><ActionForm action={resendVerification} submitLabel="Send a new confirmation link" submitClass={btnSecondary} grid={false} /></div>
          </div>
        )}
        <ActionForm action={saveProfile} submitLabel="Save profile">
          <Field label="Full name"><Input name="full_name" defaultValue={u.full_name} required /></Field>
          <Field label="Email" hint="Contact support to change your sign-in email."><Input value={u.email} disabled /></Field>
          <Field label="Mobile number"><Input name="phone" defaultValue={u.phone ?? ''} /></Field>
          <Field label="Language">
            <Select name="language" defaultValue={u.preferred_language}><option value="en">English</option><option value="af">Afrikaans</option><option value="zu">isiZulu</option></Select>
          </Field>
        </ActionForm>
      </Card>
      <Card title="Change password" className="mt-6">
        <ActionForm action={changePassword} submitLabel="Change password">
          <Field label="Current password"><Input name="current" type="password" autoComplete="current-password" required /></Field>
          <div className="hidden sm:block" />
          <Field label="New password" hint="At least 10 characters."><Input name="next" type="password" autoComplete="new-password" required /></Field>
          <Field label="Repeat new password"><Input name="confirm" type="password" autoComplete="new-password" required /></Field>
        </ActionForm>
      </Card>
      <Card title="Tax practitioner registration" className="mt-6">
        <p className="mb-4 text-sm text-slate-600">
          {isPractitioner
            ? 'Required to approve returns on behalf of a client (Tax Administration Act s 240). Your registration is shown on every approval you sign.'
            : 'Only needed if you are a registered tax practitioner approving returns for clients.'}
          {pp && <> Status: <Badge value={pp.registration_status === 'registered' ? 'active' : 'pending'} label={pp.registration_status} /></>}
        </p>
        <ActionForm action={savePractitioner} submitLabel="Save registration">
          <Field label="SARS practitioner number"><Input name="number" defaultValue={pp?.practitioner_number ?? ''} placeholder="PR-…" /></Field>
          <Field label="Recognised controlling body"><Input name="body" defaultValue={pp?.controlling_body ?? ''} placeholder="SAIT, SAICA, SAIPA…" /></Field>
          <Field label="Membership number"><Input name="body_number" defaultValue={pp?.controlling_body_number ?? ''} /></Field>
          <PasswordField fresh={a.stepUpFresh} why="Re-enter your password to confirm." />
        </ActionForm>
      </Card>
      <p className="mt-6 text-xs text-slate-500">Signed in as {u.email}. Account created {formatDate(u.created_at)}.</p>
    </>
  );
}
