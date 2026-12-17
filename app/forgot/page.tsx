import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { AuthShell } from '@/components/AuthShell';
import { Field, Input, link } from '@/components/ui';
import { forgotPassword } from '../actions/auth';

export const metadata = { title: 'Forgot password' };

export default function ForgotPage() {
  return (
    <AuthShell title="Reset your password" subtitle="We'll email you a link to choose a new password." footer={<Link className={link} href="/login">Back to sign in</Link>}>
      <ActionForm action={forgotPassword} submitLabel="Send reset link" grid={false}>
        <Field label="Email"><Input name="email" type="email" autoComplete="email" required /></Field>
      </ActionForm>
    </AuthShell>
  );
}
