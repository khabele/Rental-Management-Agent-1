import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { AuthShell } from '@/components/AuthShell';
import { Field, Input, Notice, link } from '@/components/ui';
import { login } from '../actions/auth';

export const metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string; verified?: string }> }) {
  const sp = await searchParams;
  return (
    <AuthShell title="Sign in" subtitle="Welcome back to TaxPilot SA."
      footer={<>New here? <Link className={link} href="/register">Create an account</Link></>}>
      {sp.reset && <Notice tone="ok">Your password was changed. Sign in with the new password.</Notice>}
      {sp.verified && <Notice tone="ok">Your email address is confirmed.</Notice>}
      <ActionForm action={login} submitLabel="Sign in" grid={false} submitClass="w-full inline-flex justify-center rounded-lg bg-forest-800 px-4 py-2.5 text-sm font-medium text-white hover:bg-forest-900 disabled:opacity-50">
        <input type="hidden" name="next" value={sp.next ?? ''} />
        <div className="space-y-4">
          <Field label="Email"><Input name="email" type="email" autoComplete="email" required /></Field>
          <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          <div className="text-right text-sm"><Link className={link} href="/forgot">Forgot your password?</Link></div>
        </div>
      </ActionForm>
    </AuthShell>
  );
}
