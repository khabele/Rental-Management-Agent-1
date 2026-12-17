import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { Logo } from '@/components/AuthShell';
import { OrgFields } from '@/components/OrgFields';
import { Card, Field, Input, Notice, link } from '@/components/ui';
import { requireUser } from '@/lib/session.ts';
import { accessibleOrganisations } from '@/lib/access.ts';
import { showLinksOnScreen } from '@/lib/email.ts';
import { createOrg, logout } from '../actions/auth';

export const metadata = { title: 'Set up' };

export default async function Onboarding({ searchParams }: { searchParams: Promise<{ verify?: string }> }) {
  const { user } = await requireUser();
  const sp = await searchParams;
  const existing = accessibleOrganisations(user.id).length > 0;
  return (
    <div className="mx-auto max-w-3xl p-6">
      <div className="mb-8 flex items-center justify-between">
        <Logo />
        <form action={logout}><button className="text-sm text-slate-500 hover:underline">Sign out</button></form>
      </div>
      <h1 className="text-2xl font-semibold">{existing ? 'Add another organisation' : `Welcome, ${user.full_name.split(' ')[0]}`}</h1>
      <p className="mt-1 text-slate-600">Tell us who you keep books and file taxes for. You can add more businesses, or your accounting practice, later.</p>
      {!user.email_verified_at && (
        <Notice tone="warning">
          Confirm your email address before approving tax returns. {sp.verify && showLinksOnScreen() && (
            <>Development link: <Link className={link} href={`/verify?token=${encodeURIComponent(sp.verify)}`}>confirm now</Link>.</>
          )}
        </Notice>
      )}
      <Card className="mt-6">
        <ActionForm action={createOrg} submitLabel="Continue" pendingLabel="Setting up…">
          <OrgFields />
          <Field label="Practice code (optional)" hint="If your accountant gave you a TaxPilot practice code, enter it to give their practice access. You can revoke access at any time." wide>
            <Input name="practice_code" placeholder="e.g. PRAC-8K2M9Q" />
          </Field>
          <label className="flex items-start gap-2 text-sm text-slate-700 sm:col-span-2">
            <input type="checkbox" name="ai_document_consent" className="mt-1" />
            <span>Allow AI processing of uploaded documents. Documents are sent to Anthropic&apos;s Claude API for reading; ID numbers and account numbers in text are masked first. You can change this in Settings.</span>
          </label>
        </ActionForm>
      </Card>
      {existing && <p className="mt-4 text-sm"><Link className={link} href="/dashboard">← Back to the dashboard</Link></p>}
    </div>
  );
}
