import Link from 'next/link';
import { Logo } from '@/components/AuthShell';
import { link } from '@/components/ui';

export const metadata = { title: 'Privacy notice' };

export default function Privacy() {
  return (
    <div className="mx-auto max-w-3xl p-6 leading-relaxed text-slate-700">
      <Link href="/"><Logo /></Link>
      <h1 className="mt-8 text-2xl font-semibold text-slate-900">Privacy notice (POPIA)</h1>
      <p className="mt-2 text-sm text-slate-500">Template for the operator of this TaxPilot installation to complete with its legal details.</p>
      <h2 className="mt-6 font-semibold text-slate-900">What we process and why</h2>
      <p>Your name, contact details, tax references and the financial records and documents you upload, so that we can keep your books, reconcile your bank accounts, prepare tax returns and remind you of deadlines (POPIA s 11(1)(b) and (f)).</p>
      <h2 className="mt-6 font-semibold text-slate-900">AI processing</h2>
      <p>Only when your organisation enables it, documents are sent to Anthropic&apos;s Claude API to extract their contents. Before text is sent to the AI assistant, South African ID numbers and long account or card numbers are masked. The AI can only prepare drafts; it cannot post, approve or submit anything.</p>
      <h2 className="mt-6 font-semibold text-slate-900">What we never do</h2>
      <ul className="list-disc pl-6">
        <li>We never ask for or store SARS eFiling usernames, passwords or one-time PINs.</li>
        <li>We do not submit anything to SARS on your behalf; you or your registered tax practitioner file on eFiling.</li>
        <li>We do not sell your information.</li>
      </ul>
      <h2 className="mt-6 font-semibold text-slate-900">Who can see your records</h2>
      <p>Members you add to your organisation, and staff of an accounting practice you have authorised. You can end a practice&apos;s access at any time in Settings; it stops immediately.</p>
      <h2 className="mt-6 font-semibold text-slate-900">Your rights</h2>
      <p>You may ask for access to, correction of or deletion of your personal information under Settings → Privacy. Tax records may need to be kept for five years after submission (Tax Administration Act s 29), so some deletion requests are completed only after that period. You may complain to the Information Regulator.</p>
      <h2 className="mt-6 font-semibold text-slate-900">Security</h2>
      <p>Passwords are hashed with scrypt; sessions are stored server-side; posted accounting records, approvals and the audit trail cannot be altered.</p>
      <p className="mt-8"><Link className={link} href="/register">Back</Link></p>
    </div>
  );
}
