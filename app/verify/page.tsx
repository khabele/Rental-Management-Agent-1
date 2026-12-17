import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/AuthShell';
import { link } from '@/components/ui';
import { verifyEmail } from '@/lib/users.ts';
import { UserError } from '@/lib/db.ts';

export const metadata = { title: 'Confirm email' };

export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  let error = 'This link is missing its token.';
  if (token) {
    try { verifyEmail(token); error = ''; } catch (e) { error = e instanceof UserError ? e.message : 'Could not confirm the email address.'; }
  }
  if (!error) redirect('/dashboard?verified=1');
  return (
    <AuthShell title="Confirm your email" footer={<Link className={link} href="/settings?tab=profile">Request a new link</Link>}>
      <p className="text-sm text-red-700">{error}</p>
    </AuthShell>
  );
}
