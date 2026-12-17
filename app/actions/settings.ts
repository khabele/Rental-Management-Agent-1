'use server';
import { redirect } from 'next/navigation';
import * as orgs from '@/lib/orgs.ts';
import * as users from '@/lib/users.ts';
import { UserError } from '@/lib/db.ts';
import { sessionToken } from '@/lib/session.ts';
import type { FormState } from '@/components/ActionForm';
import { act, done, has, s, stepUp } from './util';

export async function saveOrganisation(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(async (a) => {
    const refs = { tax_reference: s(fd, 'tax_reference'), vat_number: s(fd, 'vat_number'), paye_reference: s(fd, 'paye_reference') };
    const changedRefs = (Object.keys(refs) as (keyof typeof refs)[]).some((k) => (a.org[k] ?? '') !== refs[k].replace(/\s/g, ''));
    if (changedRefs) await stepUp(a, fd); // tax references are sensitive: confirm identity before changing
    orgs.updateOrganisation(a.ctx, {
      name: s(fd, 'name'), trading_name: s(fd, 'trading_name'), entity_type: a.org.entity_type, registration_number: s(fd, 'registration_number'), ...refs,
      financial_year_end_month: s(fd, 'financial_year_end_month') || a.org.financial_year_end_month, vat_period_months: s(fd, 'vat_period_months') || null,
      address: s(fd, 'address'), contact_email: s(fd, 'contact_email'), contact_phone: s(fd, 'contact_phone'), ai_document_consent: !!a.org.ai_document_consent,
    });
  });
  if (!r.ok) return r.state;
  return done('Organisation details saved.', '/settings');
}

export async function saveConsent(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act((a) => orgs.updateOrganisation(a.ctx, { ...a.org, trading_name: a.org.trading_name ?? '', registration_number: a.org.registration_number ?? '', tax_reference: a.org.tax_reference ?? '', vat_number: a.org.vat_number ?? '',
    paye_reference: a.org.paye_reference ?? '', address: a.org.address ?? '', contact_email: a.org.contact_email ?? '', contact_phone: a.org.contact_phone ?? '', is_demo: !!a.org.is_demo, ai_document_consent: has(fd, 'consent') }));
  if (!r.ok) return r.state;
  return done(has(fd, 'consent') ? 'AI document processing is on.' : 'AI document processing is off.', '/settings');
}

export async function addMember(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.addMember(ctx, s(fd, 'email'), s(fd, 'role')));
  if (!r.ok) return r.state;
  return done('Member added.', '/settings');
}
export async function removeMember(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.removeMember(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Member removed.', '/settings');
}
export async function setPlan(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.setPlan(ctx, s(fd, 'plan')));
  if (!r.ok) return r.state;
  return done('Plan changed. (No payment is collected in this version.)', '/settings');
}
export async function authorisePractice(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.authorisePractice(ctx, s(fd, 'code')));
  if (!r.ok) return r.state;
  return done(`${r.value} is now authorised. Their assigned staff can work on your records until you end the engagement.`, '/settings');
}
export async function endEngagement(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.endEngagement(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Access ended. The practice can no longer see your records.', '/');
}
export async function dataRequest(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.requestDataAction(ctx, s(fd, 'kind'), s(fd, 'details')));
  if (!r.ok) return r.state;
  return done('Request logged. The information officer will respond within 30 days.', '/settings');
}

export async function saveProfile(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ user }) => users.updateProfile(user.id, { fullName: s(fd, 'full_name'), phone: s(fd, 'phone'), language: s(fd, 'language') }));
  if (!r.ok) return r.state;
  return done('Profile saved.', '/settings');
}
export async function changePassword(_: FormState, fd: FormData): Promise<FormState> {
  if (String(fd.get('next')) !== String(fd.get('confirm'))) return { error: 'The new passwords do not match.' };
  const token = await sessionToken();
  const r = await act(({ user }) => { if (!token) throw new UserError('Sign in again.'); users.changePassword(user.id, token, String(fd.get('current') ?? ''), String(fd.get('next') ?? '')); });
  if (!r.ok) return r.state;
  return done('Password changed. Other devices have been signed out.', '/settings');
}
export async function savePractitioner(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(async (a) => { await stepUp(a, fd); users.savePractitionerProfile(a.user.id, { number: s(fd, 'number'), body: s(fd, 'body'), bodyNumber: s(fd, 'body_number') }); });
  if (!r.ok) return r.state;
  return done('Practitioner details saved.', '/settings');
}

// ---------------------------------------------------------------- practice side
export async function rotateCode(_: FormState): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.rotateInviteCode(ctx));
  if (!r.ok) return r.state;
  return done(`New code: ${r.value}. The old code no longer works.`, '/clients');
}
export async function assignStaff(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.assignStaff(ctx, s(fd, 'client'), s(fd, 'user'), s(fd, 'role'), s(fd, 'expires') ? `${s(fd, 'expires')}T23:59:59.000Z` : null));
  if (!r.ok) return r.state;
  return done('Staff member assigned.', '/clients');
}
export async function revokeStaff(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.revokeStaff(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Access revoked.', '/clients');
}
export async function endClient(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => orgs.endEngagement(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  redirect('/clients');
}
