'use server';
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { UserError } from '@/lib/db.ts';
import * as users from '@/lib/users.ts';
import { createOrganisation, authorisePractice } from '@/lib/orgs.ts';
import { sendEmail, showLinksOnScreen } from '@/lib/email.ts';
import { clearSession, requireUser, setCurrentOrg, setSessionCookie } from '@/lib/session.ts';
import type { FormState } from '@/components/ActionForm';
import { s } from './util';

async function origin() {
  const h = await headers();
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  return `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`;
}

function attempt<T>(fn: () => T): { ok: true; value: T } | { ok: false; error: string } {
  try { return { ok: true, value: fn() }; } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    console.error(e);
    return { ok: false, error: 'Something went wrong. Please try again.' };
  }
}

export async function login(_: FormState, fd: FormData): Promise<FormState> {
  const r = attempt(() => users.authenticate(s(fd, 'email'), String(fd.get('password') ?? '')));
  if (!r.ok) return { error: r.error };
  await setSessionCookie(users.createSession(r.value.id));
  const next = s(fd, 'next');
  redirect(next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');
}

export async function register(_: FormState, fd: FormData): Promise<FormState> {
  if (!fd.get('terms')) return { error: 'Accept the terms and the privacy notice to continue.' };
  const r = attempt(() => users.registerUser({ email: s(fd, 'email'), fullName: s(fd, 'full_name'), password: String(fd.get('password') ?? ''), phone: s(fd, 'phone') }));
  if (!r.ok) return { error: r.error };
  const link = `${await origin()}/verify?token=${r.value.verifyToken}`;
  await sendEmail(r.value.user.email, 'Confirm your TaxPilot SA email address', `Welcome to TaxPilot SA.\n\nConfirm your email address: ${link}\n\nThe link is valid for 48 hours.`);
  await setSessionCookie(users.createSession(r.value.user.id));
  redirect(showLinksOnScreen() ? `/onboarding?verify=${encodeURIComponent(r.value.verifyToken)}` : '/onboarding');
}

export async function resendVerification(): Promise<FormState> {
  const { user } = await requireUser();
  if (user.email_verified_at) return { ok: 'Your email address is already confirmed.' };
  const token = users.createToken(user.id, 'verify_email', 48);
  const link = `${await origin()}/verify?token=${token}`;
  const sent = await sendEmail(user.email, 'Confirm your TaxPilot SA email address', `Confirm your email address: ${link}`);
  return { ok: sent ? `We sent a new link to ${user.email}.` : showLinksOnScreen() ? `Email is not configured. Development link: ${link}` : 'Email is not configured on this server. Ask your administrator.' };
}

export async function forgotPassword(_: FormState, fd: FormData): Promise<FormState> {
  const r = users.requestPasswordReset(s(fd, 'email'));
  if (r) {
    const link = `${await origin()}/reset?token=${r.token}`;
    const sent = await sendEmail(s(fd, 'email'), 'Reset your TaxPilot SA password', `Reset your password: ${link}\n\nThe link is valid for 1 hour. If you did not ask for this, ignore this email.`);
    if (!sent && showLinksOnScreen()) return { ok: `Email is not configured. Development link: ${link}` };
  }
  // Same answer whether or not the address exists.
  return { ok: 'If that address has an account, we have sent a reset link to it.' };
}

export async function resetPassword(_: FormState, fd: FormData): Promise<FormState> {
  if (String(fd.get('password')) !== String(fd.get('confirm'))) return { error: 'The passwords do not match.' };
  const r = attempt(() => users.resetPassword(s(fd, 'token'), String(fd.get('password') ?? '')));
  if (!r.ok) return { error: r.error };
  redirect('/login?reset=1');
}

export async function logout() {
  await clearSession();
  redirect('/login');
}

export async function createOrg(_: FormState, fd: FormData): Promise<FormState> {
  const { user } = await requireUser();
  const r = attempt(() => createOrganisation(user.id, {
    name: s(fd, 'name'), entity_type: s(fd, 'entity_type'), registration_number: s(fd, 'registration_number'),
    tax_reference: s(fd, 'tax_reference'), vat_number: s(fd, 'vat_number'), paye_reference: s(fd, 'paye_reference'),
    financial_year_end_month: Number(s(fd, 'financial_year_end_month') || 2), vat_period_months: Number(s(fd, 'vat_period_months') || 2),
    ai_document_consent: fd.get('ai_document_consent') === 'on',
  }));
  if (!r.ok) return { error: r.error };
  await setCurrentOrg(r.value);
  const code = s(fd, 'practice_code');
  if (code) {
    const a = attempt(() => authorisePractice({ userId: user.id, orgId: r.value }, code));
    if (!a.ok) redirect('/settings?tab=access&error=' + encodeURIComponent(a.error));
  }
  redirect('/dashboard');
}

export async function switchOrg(fd: FormData) {
  await requireUser();
  await setCurrentOrg(s(fd, 'org'));
  redirect('/dashboard');
}
