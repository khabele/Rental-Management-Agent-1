import { ActionForm } from '@/components/ActionForm';
import { AuthShell } from '@/components/AuthShell';
import { Field, Input } from '@/components/ui';
import { resetPassword } from '../actions/auth';

export const metadata = { title: 'Choose a new password' };

export default async function ResetPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <AuthShell title="Choose a new password" subtitle="You will be signed out on all other devices.">
      <ActionForm action={resetPassword} submitLabel="Change password" grid={false}>
        <input type="hidden" name="token" value={token ?? ''} />
        <div className="space-y-4">
          <Field label="New password" hint="At least 10 characters with letters and a number."><Input name="password" type="password" autoComplete="new-password" required /></Field>
          <Field label="Repeat the new password"><Input name="confirm" type="password" autoComplete="new-password" required /></Field>
        </div>
      </ActionForm>
    </AuthShell>
  );
}
