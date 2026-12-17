import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { AuthShell } from '@/components/AuthShell';
import { Field, Input, link } from '@/components/ui';
import { register } from '../actions/auth';

export const metadata = { title: 'Create an account' };

export default function RegisterPage() {
  return (
    <AuthShell title="Create your account" subtitle="For business owners, individual taxpayers and accounting practices."
      footer={<>Already registered? <Link className={link} href="/login">Sign in</Link></>}>
      <ActionForm action={register} submitLabel="Create account" grid={false} submitClass="w-full inline-flex justify-center rounded-lg bg-forest-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-forest-900 disabled:opacity-50">
        <div className="space-y-4">
          <Field label="Full name"><Input name="full_name" autoComplete="name" required /></Field>
          <Field label="Email"><Input name="email" type="email" autoComplete="email" required /></Field>
          <Field label="Mobile number (optional)"><Input name="phone" type="tel" autoComplete="tel" /></Field>
          <Field label="Password" hint="At least 10 characters with letters and a number."><Input name="password" type="password" autoComplete="new-password" required minLength={10} /></Field>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" name="terms" className="mt-1" required />
            <span>I accept the terms of use and the <Link className={link} href="/privacy" target="_blank">privacy notice</Link>, which explains how my personal information is processed under POPIA.</span>
          </label>
        </div>
      </ActionForm>
    </AuthShell>
  );
}
