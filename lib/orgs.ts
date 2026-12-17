// Organisations, members, practice-client engagements and staff authorisations.
import crypto from 'node:crypto';
import { all, get, run, tx, uuid, UserError, AccessDenied } from './db.ts';
import { audit } from './audit.ts';
import { requireAccess, type Ctx } from './access.ts';
import { DEFAULT_ACCOUNTS } from './coa.ts';
import { ENTITY_TYPES, PERSON_TYPES, ROLES, type EntityType, type Role } from './constants.ts';
import './reference.ts';

export type Organisation = {
  id: string; name: string; trading_name: string | null; entity_type: EntityType; registration_number: string | null;
  tax_reference: string | null; vat_number: string | null; paye_reference: string | null; financial_year_end_month: number;
  vat_period_months: number | null; address: string | null; contact_email: string | null; contact_phone: string | null;
  is_practice: number; plan_code: string; ai_document_consent: number; invite_code: string | null; is_demo: number; created_at: string;
};

const clean = (v: unknown) => {
  const s = String(v ?? '').trim();
  return s ? s : null;
};

// SARS reference formats (validated loosely: the authoritative check is SARS's own).
export function validateRefs(o: { tax_reference?: string | null; vat_number?: string | null; paye_reference?: string | null }) {
  if (o.tax_reference && !/^\d{10}$/.test(o.tax_reference.replace(/\s/g, ''))) throw new UserError('An income tax reference number has 10 digits.');
  if (o.vat_number && !/^4\d{9}$/.test(o.vat_number.replace(/\s/g, ''))) throw new UserError('A VAT number has 10 digits and starts with 4.');
  if (o.paye_reference && !/^7\d{9}$/.test(o.paye_reference.replace(/\s/g, ''))) throw new UserError('A PAYE reference has 10 digits and starts with 7.');
}

export type OrgInput = {
  name: string; trading_name?: string; entity_type: string; registration_number?: string; tax_reference?: string; vat_number?: string;
  paye_reference?: string; financial_year_end_month?: number | string; vat_period_months?: number | string | null; address?: string;
  contact_email?: string; contact_phone?: string; ai_document_consent?: boolean; is_demo?: boolean;
};

function normaliseOrg(input: OrgInput) {
  const entity = input.entity_type as EntityType;
  if (!(entity in ENTITY_TYPES)) throw new UserError('Choose a valid entity type.');
  const name = clean(input.name);
  if (!name || name.length < 2) throw new UserError('Enter the legal name.');
  const fye = Number(input.financial_year_end_month || (PERSON_TYPES.includes(entity) ? 2 : 2));
  if (!(fye >= 1 && fye <= 12)) throw new UserError('Choose the financial year-end month.');
  const refs = {
    tax_reference: clean(input.tax_reference)?.replace(/\s/g, '') ?? null,
    vat_number: clean(input.vat_number)?.replace(/\s/g, '') ?? null,
    paye_reference: clean(input.paye_reference)?.replace(/\s/g, '') ?? null,
  };
  validateRefs(refs);
  if (PERSON_TYPES.includes(entity) && entity === 'individual' && fye !== 2) throw new UserError('Individuals have a February year of assessment.');
  const vatMonths = refs.vat_number ? Number(input.vat_period_months || 2) : null;
  if (vatMonths != null && ![1, 2, 4, 6, 12].includes(vatMonths)) throw new UserError('Choose a valid VAT period.');
  return { entity, name, fye, refs, vatMonths };
}

export function createOrganisation(userId: string, input: OrgInput): string {
  const { entity, name, fye, refs, vatMonths } = normaliseOrg(input);
  const id = uuid();
  const isPractice = entity === 'accounting_practice';
  const role: Role = entity === 'individual' ? 'individual' : 'owner';
  tx(() => {
    run(
      `INSERT INTO organisations (id, name, trading_name, entity_type, registration_number, tax_reference, vat_number, paye_reference,
         financial_year_end_month, vat_period_months, address, contact_email, contact_phone, is_practice, plan_code, ai_document_consent,
         invite_code, is_demo, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, name, clean(input.trading_name), entity, clean(input.registration_number), refs.tax_reference, refs.vat_number, refs.paye_reference,
      fye, vatMonths, clean(input.address), clean(input.contact_email), clean(input.contact_phone), isPractice ? 1 : 0,
      isPractice ? 'practice' : 'small_business', input.ai_document_consent ? 1 : 0,
      isPractice ? newInviteCode() : null, input.is_demo ? 1 : 0, userId,
    );
    run('INSERT INTO organisation_members (id, organisation_id, user_id, role) VALUES (?,?,?,?)', uuid(), id, userId, role);
    if (!isPractice) {
      for (const [code, accName, type, subtype, taxTreatment] of DEFAULT_ACCOUNTS)
        run(
          'INSERT INTO chart_of_accounts (id, organisation_id, account_code, account_name, account_type, subtype, tax_treatment, is_system) VALUES (?,?,?,?,?,?,?,1)',
          uuid(), id, code, accName, type, subtype, taxTreatment,
        );
      run(
        `INSERT INTO bank_accounts (id, organisation_id, bank_name, account_name, ledger_account_id)
         SELECT ?, ?, 'Main bank', 'Current account', id FROM chart_of_accounts WHERE organisation_id=? AND account_code='1000'`,
        uuid(), id, id,
      );
      syncTaxProfiles(id, refs);
    }
    audit({ orgId: id, userId, action: 'organisation.created', resourceType: 'organisation', resourceId: id, metadata: { entity_type: entity, name } });
  });
  return id;
}

function syncTaxProfiles(orgId: string, refs: { tax_reference: string | null; vat_number: string | null; paye_reference: string | null }) {
  const set = (type: string, ref: string | null) =>
    run(
      `INSERT INTO tax_profiles (id, organisation_id, tax_type, tax_reference, registration_status) VALUES (?,?,?,?,?)
       ON CONFLICT(organisation_id, tax_type) DO UPDATE SET tax_reference=excluded.tax_reference, registration_status=excluded.registration_status`,
      uuid(), orgId, type, ref, ref ? 'registered' : 'not_registered',
    );
  set('INCOME_TAX', refs.tax_reference);
  set('VAT', refs.vat_number);
  set('PAYE', refs.paye_reference);
}

export function updateOrganisation(ctx: Ctx, input: OrgInput) {
  requireAccess(ctx, 'manage_org');
  const before = getOrganisation(ctx.orgId);
  const { name, fye, refs, vatMonths } = normaliseOrg({ ...input, entity_type: before.entity_type });
  tx(() => {
    run(
      `UPDATE organisations SET name=?, trading_name=?, registration_number=?, tax_reference=?, vat_number=?, paye_reference=?,
         financial_year_end_month=?, vat_period_months=?, address=?, contact_email=?, contact_phone=?, ai_document_consent=? WHERE id=?`,
      name, clean(input.trading_name), clean(input.registration_number), refs.tax_reference, refs.vat_number, refs.paye_reference, fye, vatMonths,
      clean(input.address), clean(input.contact_email), clean(input.contact_phone), input.ai_document_consent ? 1 : 0, ctx.orgId,
    );
    if (!before.is_practice) syncTaxProfiles(ctx.orgId, refs);
    const changed: Record<string, [unknown, unknown]> = {};
    for (const k of ['name', 'tax_reference', 'vat_number', 'paye_reference', 'financial_year_end_month', 'ai_document_consent'] as const) {
      const after = getOrganisation(ctx.orgId)[k];
      if (after !== before[k]) changed[k] = [before[k], after];
    }
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'organisation.updated', resourceType: 'organisation', resourceId: ctx.orgId, metadata: changed });
  });
}

export function getOrganisation(orgId: string): Organisation {
  const o = get<Organisation>('SELECT * FROM organisations WHERE id=?', orgId);
  if (!o) throw new AccessDenied('Organisation not found.');
  return o;
}

export function isVatRegistered(orgId: string) {
  return !!getOrganisation(orgId).vat_number;
}

// ---------------------------------------------------------------- plan limits
export function planFor(orgId: string) {
  return get<{ code: string; name: string; max_members: number | null; monthly_document_limit: number | null; max_clients: number | null; features: string }>(
    'SELECT p.* FROM plans p JOIN organisations o ON o.plan_code=p.code WHERE o.id=?', orgId)!;
}
export function setPlan(ctx: Ctx, code: string) {
  requireAccess(ctx, 'manage_org');
  if (!get('SELECT 1 FROM plans WHERE code=?', code)) throw new UserError('Unknown plan.');
  run('UPDATE organisations SET plan_code=? WHERE id=?', code, ctx.orgId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'organisation.plan_changed', metadata: { plan: code } });
}

// ---------------------------------------------------------------- members
export function listMembers(ctx: Ctx) {
  requireAccess(ctx, 'view');
  return all<{ id: string; user_id: string; full_name: string; email: string; role: Role; status: string }>(
    `SELECT m.id, m.user_id, p.full_name, p.email, m.role, m.status FROM organisation_members m JOIN profiles p ON p.id=m.user_id
      WHERE m.organisation_id=? AND m.status='active' ORDER BY p.full_name`, ctx.orgId);
}

export function addMember(ctx: Ctx, email: string, role: string) {
  requireAccess(ctx, 'manage_org');
  if (!(role in ROLES) || role === 'individual') throw new UserError('Choose a valid role.');
  const user = get<{ id: string }>('SELECT id FROM profiles WHERE email=?', email.trim().toLowerCase());
  if (!user) throw new UserError('No TaxPilot account uses that email. Ask the person to register first, then add them.');
  const plan = planFor(ctx.orgId);
  const count = get<{ n: number }>("SELECT COUNT(DISTINCT user_id) AS n FROM organisation_members WHERE organisation_id=? AND status='active'", ctx.orgId)!.n;
  const already = get('SELECT 1 FROM organisation_members WHERE organisation_id=? AND user_id=? AND status=\'active\'', ctx.orgId, user.id);
  if (!already && plan.max_members != null && count >= plan.max_members) throw new UserError(`The ${plan.name} plan allows ${plan.max_members} user(s). Change plan to add more.`);
  run(
    `INSERT INTO organisation_members (id, organisation_id, user_id, role, status) VALUES (?,?,?,?, 'active')
     ON CONFLICT(organisation_id, user_id, role) DO UPDATE SET status='active'`,
    uuid(), ctx.orgId, user.id, role,
  );
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'member.added', resourceType: 'profile', resourceId: user.id, metadata: { role } });
}

export function removeMember(ctx: Ctx, memberId: string) {
  requireAccess(ctx, 'manage_org');
  const m = get<{ user_id: string; role: string }>("SELECT user_id, role FROM organisation_members WHERE id=? AND organisation_id=? AND status='active'", memberId, ctx.orgId);
  if (!m) throw new UserError('Member not found.');
  if (['owner', 'individual'].includes(m.role)) {
    const owners = get<{ n: number }>("SELECT COUNT(*) AS n FROM organisation_members WHERE organisation_id=? AND role IN ('owner','individual') AND status='active'", ctx.orgId)!.n;
    if (owners <= 1) throw new UserError('An organisation must keep at least one owner.');
  }
  run("UPDATE organisation_members SET status='removed' WHERE id=?", memberId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'member.removed', resourceType: 'profile', resourceId: m.user_id, metadata: { role: m.role } });
}

// ---------------------------------------------------------------- practices and clients
function newInviteCode() {
  return 'TP-' + crypto.randomBytes(5).toString('hex').toUpperCase();
}
export function rotateInviteCode(ctx: Ctx) {
  requireAccess(ctx, 'manage_org');
  if (!getOrganisation(ctx.orgId).is_practice) throw new UserError('Only accounting practices have an authorisation code.');
  const code = newInviteCode();
  run('UPDATE organisations SET invite_code=? WHERE id=?', code, ctx.orgId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'practice.invite_code_rotated' });
  return code;
}

/** Called by the CLIENT's owner: explicitly authorises a practice to act for this organisation. */
export function authorisePractice(ctx: Ctx, code: string) {
  requireAccess(ctx, 'manage_org');
  const client = getOrganisation(ctx.orgId);
  if (client.is_practice) throw new UserError('A practice cannot be a client in this workflow.');
  const practice = get<{ id: string; name: string }>('SELECT id, name FROM organisations WHERE invite_code=? AND is_practice=1', code.trim().toUpperCase());
  if (!practice) throw new UserError('No practice uses that authorisation code. Check it with your accountant.');
  const plan = planFor(practice.id);
  const n = get<{ n: number }>("SELECT COUNT(*) AS n FROM clients WHERE practice_organisation_id=? AND engagement_status='active'", practice.id)!.n;
  if (plan.max_clients != null && n >= plan.max_clients) throw new UserError('That practice has reached its client limit.');
  const existing = get<{ id: string }>('SELECT id FROM clients WHERE practice_organisation_id=? AND client_organisation_id=?', practice.id, ctx.orgId);
  tx(() => {
    if (existing)
      run("UPDATE clients SET engagement_status='active', authorised_by=?, authorised_at=?, ended_by=NULL, ended_at=NULL WHERE id=?", ctx.userId, new Date().toISOString(), existing.id);
    else
      run('INSERT INTO clients (id, practice_organisation_id, client_organisation_id, client_type, authorised_by) VALUES (?,?,?,?,?)',
        uuid(), practice.id, ctx.orgId, client.entity_type, ctx.userId);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'client.practice_authorised', resourceType: 'organisation', resourceId: practice.id, metadata: { practice: practice.name } });
    audit({ orgId: practice.id, userId: ctx.userId, action: 'practice.client_authorised', resourceType: 'organisation', resourceId: ctx.orgId, metadata: { client: client.name } });
  });
  return practice.name;
}

/** Either the client's owner or the practice can end an engagement. Access stops immediately. */
export function endEngagement(ctx: Ctx, clientId: string) {
  requireAccess(ctx, 'manage_org');
  const c = get<{ id: string; practice_organisation_id: string; client_organisation_id: string }>(
    "SELECT * FROM clients WHERE id=? AND (practice_organisation_id=? OR client_organisation_id=?) AND engagement_status='active'", clientId, ctx.orgId, ctx.orgId);
  if (!c) throw new UserError('Engagement not found.');
  tx(() => {
    const now = new Date().toISOString();
    run("UPDATE clients SET engagement_status='ended', ended_by=?, ended_at=? WHERE id=?", ctx.userId, now, c.id);
    run('UPDATE client_authorisations SET revoked_at=?, revoked_by=? WHERE client_id=? AND revoked_at IS NULL', now, ctx.userId, c.id);
    for (const org of [c.practice_organisation_id, c.client_organisation_id])
      audit({ orgId: org, userId: ctx.userId, action: 'client.engagement_ended', resourceType: 'client', resourceId: c.id });
  });
}

/** Engagements as seen by a client organisation. */
export function practicesForClient(ctx: Ctx) {
  requireAccess(ctx, 'view');
  return all<{ id: string; practice: string; authorised_at: string; staff: string | null }>(
    `SELECT c.id, o.name AS practice, c.authorised_at,
            (SELECT GROUP_CONCAT(p.full_name || ' (' || ca.permission_type || ')', ', ') FROM client_authorisations ca JOIN profiles p ON p.id=ca.authorised_user_id
              WHERE ca.client_id=c.id AND ca.revoked_at IS NULL AND (ca.expires_at IS NULL OR ca.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))) AS staff
       FROM clients c JOIN organisations o ON o.id=c.practice_organisation_id
      WHERE c.client_organisation_id=? AND c.engagement_status='active'`, ctx.orgId);
}

/** Client list for a practice workspace (ctx.orgId = the practice). */
export function listClients(ctx: Ctx) {
  requireAccess(ctx, 'view');
  return all<{ id: string; client_organisation_id: string; name: string; entity_type: string; tax_reference: string | null; authorised_at: string }>(
    `SELECT c.id, c.client_organisation_id, o.name, o.entity_type, o.tax_reference, c.authorised_at
       FROM clients c JOIN organisations o ON o.id=c.client_organisation_id
      WHERE c.practice_organisation_id=? AND c.engagement_status='active' ORDER BY o.name`, ctx.orgId);
}

export function clientAssignments(ctx: Ctx, clientId: string) {
  requireAccess(ctx, 'view');
  return all<{ id: string; user_id: string; full_name: string; permission_type: string; granted_at: string; expires_at: string | null }>(
    `SELECT ca.id, ca.authorised_user_id AS user_id, p.full_name, ca.permission_type, ca.granted_at, ca.expires_at
       FROM client_authorisations ca JOIN clients c ON c.id=ca.client_id JOIN profiles p ON p.id=ca.authorised_user_id
      WHERE ca.client_id=? AND c.practice_organisation_id=? AND ca.revoked_at IS NULL ORDER BY p.full_name`, clientId, ctx.orgId);
}

/** Practice assigns one of its own staff to an authorised client. */
export function assignStaff(ctx: Ctx, clientId: string, userId: string, permission: string, expiresAt?: string | null) {
  requireAccess(ctx, 'manage_clients');
  const c = get<{ id: string; client_organisation_id: string }>("SELECT * FROM clients WHERE id=? AND practice_organisation_id=? AND engagement_status='active'", clientId, ctx.orgId);
  if (!c) throw new UserError('Client engagement not found or not authorised by the client.');
  if (!['bookkeeper', 'accountant', 'tax_practitioner', 'approver', 'read_only'].includes(permission)) throw new UserError('Choose a valid role.');
  if (!get("SELECT 1 FROM organisation_members WHERE organisation_id=? AND user_id=? AND status='active'", ctx.orgId, userId))
    throw new UserError('Only members of your practice can be assigned to clients.');
  run('UPDATE client_authorisations SET revoked_at=?, revoked_by=? WHERE client_id=? AND authorised_user_id=? AND permission_type=? AND revoked_at IS NULL',
    new Date().toISOString(), ctx.userId, clientId, userId, permission);
  const id = uuid();
  run('INSERT INTO client_authorisations (id, client_id, authorised_user_id, permission_type, granted_by, expires_at) VALUES (?,?,?,?,?,?)',
    id, clientId, userId, permission, ctx.userId, expiresAt || null);
  for (const org of [ctx.orgId, c.client_organisation_id])
    audit({ orgId: org, userId: ctx.userId, action: 'client.staff_assigned', resourceType: 'profile', resourceId: userId, metadata: { permission, expires_at: expiresAt ?? null } });
  return id;
}

export function revokeStaff(ctx: Ctx, authorisationId: string) {
  requireAccess(ctx, 'manage_clients');
  const a = get<{ id: string; client_organisation_id: string; authorised_user_id: string }>(
    `SELECT ca.id, c.client_organisation_id, ca.authorised_user_id FROM client_authorisations ca JOIN clients c ON c.id=ca.client_id
      WHERE ca.id=? AND c.practice_organisation_id=? AND ca.revoked_at IS NULL`, authorisationId, ctx.orgId);
  if (!a) throw new UserError('Assignment not found.');
  run('UPDATE client_authorisations SET revoked_at=?, revoked_by=? WHERE id=?', new Date().toISOString(), ctx.userId, a.id);
  for (const org of [ctx.orgId, a.client_organisation_id])
    audit({ orgId: org, userId: ctx.userId, action: 'client.staff_revoked', resourceType: 'profile', resourceId: a.authorised_user_id });
}

export function requestDataAction(ctx: Ctx, kind: string, details: string) {
  requireAccess(ctx, 'manage_org');
  if (!['access', 'deletion', 'correction'].includes(kind)) throw new UserError('Choose a request type.');
  run('INSERT INTO data_requests (id, organisation_id, requested_by, kind, details) VALUES (?,?,?,?,?)', uuid(), ctx.orgId, ctx.userId, kind, details.trim() || null);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'popia.request_logged', metadata: { kind } });
}
