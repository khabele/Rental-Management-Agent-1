import { redirect } from 'next/navigation';
import { appContext } from '@/lib/session.ts';
import * as orgs from '@/lib/orgs.ts';
import { ENTITY_TYPES, ROLES } from '@/lib/constants.ts';
import { formatDate } from '@/lib/dates.ts';
import { ActionForm } from '@/components/ActionForm';
import { Card, Empty, Field, Input, Notice, PageHeader, Select, btnSecondary, btnSmall } from '@/components/ui';
import { addMember, assignStaff, endClient, removeMember, revokeStaff, rotateCode } from '@/app/actions/settings';

export const metadata = { title: 'Clients & staff' };
const CLIENT_ROLES = ['bookkeeper', 'accountant', 'tax_practitioner', 'approver', 'read_only'] as const;

export default async function Clients() {
  const a = await appContext();
  if (!a.org.is_practice) redirect('/settings?tab=access');
  const manageClients = a.can('manage_clients');
  const manageOrg = a.can('manage_org');
  const clients = orgs.listClients(a.ctx);
  const staff = orgs.listMembers(a.ctx);
  const people = [...new Map(staff.map((m) => [m.user_id, m])).values()];
  const plan = orgs.planFor(a.org.id);

  return (
    <>
      <PageHeader title="Clients & staff" subtitle={`${clients.length} active client${clients.length === 1 ? '' : 's'}${plan.max_clients != null ? ` of ${plan.max_clients} on the ${plan.name} plan` : ''}`} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Your authorisation code">
          <p className="mb-3 text-sm text-slate-600">
            A client signs in to their own TaxPilot organisation and enters this code under Settings → Accountant access. Only the client can grant access, and they can end it at any time.
          </p>
          <p className="mb-4 font-mono text-lg tracking-wider text-forest-800">{a.org.invite_code ?? '—'}</p>
          {manageOrg && (
            <ActionForm action={rotateCode} submitLabel="Issue a new code" submitClass={btnSecondary} grid={false}
              confirm="Issue a new code? The current code stops working. Existing clients are not affected." />
          )}
        </Card>

        <Card title="Practice staff">
          <ul className="divide-y divide-slate-100 text-sm">
            {staff.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-2 py-2">
                <span>{m.full_name} <span className="text-slate-500">· {ROLES[m.role]}</span></span>
                {manageOrg && m.user_id !== a.user.id && (
                  <ActionForm action={removeMember} submitLabel="Remove" submitClass={btnSmall} grid={false} confirm={`Remove ${m.full_name} from the practice?`}>
                    <input type="hidden" name="id" value={m.id} />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
          {manageOrg && (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <ActionForm action={addMember} submitLabel="Add" inline>
                <div className="min-w-48 flex-1"><Input name="email" type="email" placeholder="Email of a registered user" required /></div>
                <Select name="role" defaultValue="bookkeeper">{CLIENT_ROLES.map((r) => <option key={r} value={r}>{ROLES[r]}</option>)}</Select>
              </ActionForm>
            </div>
          )}
        </Card>
      </div>

      <h2 className="mb-3 mt-8 text-lg font-semibold text-slate-900">Clients</h2>
      {!clients.length && <Card><Empty>No clients yet. Share your authorisation code with a client to get started.</Empty></Card>}
      <div className="space-y-4">
        {clients.map((c) => {
          const assigned = orgs.clientAssignments(a.ctx, c.id);
          return (
            <Card key={c.id} title={c.name}
              actions={manageOrg && (
                <ActionForm action={endClient} submitLabel="End engagement" submitClass={btnSmall} grid={false}
                  confirm={`End the engagement with ${c.name}? All staff lose access immediately.`}>
                  <input type="hidden" name="id" value={c.id} />
                </ActionForm>
              )}>
              <p className="mb-3 text-sm text-slate-500">
                {ENTITY_TYPES[c.entity_type as keyof typeof ENTITY_TYPES] ?? c.entity_type} · Tax ref {c.tax_reference ?? 'not captured'} · Authorised by the client on {formatDate(c.authorised_at)}
              </p>
              {assigned.length ? (
                <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                  {assigned.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span>
                        {s.full_name} <span className="text-slate-500">· {ROLES[s.permission_type as keyof typeof ROLES] ?? s.permission_type}</span>
                        {s.expires_at && <span className="text-xs text-slate-500"> · until {formatDate(s.expires_at)}</span>}
                      </span>
                      {manageClients && (
                        <ActionForm action={revokeStaff} submitLabel="Revoke" submitClass={btnSmall} grid={false} confirm={`Revoke ${s.full_name}'s access to ${c.name}?`}>
                          <input type="hidden" name="id" value={s.id} />
                        </ActionForm>
                      )}
                    </li>
                  ))}
                </ul>
              ) : <div className="mb-4"><Notice tone="warning">Nobody is assigned. Assign staff before they can open this client.</Notice></div>}
              {manageClients && (
                <ActionForm action={assignStaff} submitLabel="Assign" inline>
                  <input type="hidden" name="client" value={c.id} />
                  <Field label="Staff member">
                    <Select name="user" required>{people.map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}</Select>
                  </Field>
                  <Field label="Role for this client">
                    <Select name="role" defaultValue="bookkeeper">{CLIENT_ROLES.map((r) => <option key={r} value={r}>{ROLES[r]}</option>)}</Select>
                  </Field>
                  <Field label="Expires (optional)"><Input name="expires" type="date" /></Field>
                </ActionForm>
              )}
            </Card>
          );
        })}
      </div>
    </>
  );
}
