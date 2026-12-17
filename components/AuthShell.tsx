import type { ReactNode } from 'react';
import Link from 'next/link';

export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold ${light ? 'text-white' : 'text-forest-900'}`}>
      <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden>
        <rect width="32" height="32" rx="8" fill={light ? '#ffffff' : '#123826'} />
        <path d="M8 21 L14 15 L18 19 L24 11" stroke={light ? '#123826' : '#ffffff'} strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="24" cy="11" r="2.2" fill="#f97316" />
      </svg>
      <span>TaxPilot <span className={light ? 'text-forest-200' : 'text-forest-600'}>SA</span></span>
    </span>
  );
}

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <aside className="hidden flex-col justify-between bg-forest-900 p-10 text-forest-50 lg:flex lg:w-[42%]">
        <Link href="/"><Logo light /></Link>
        <div>
          <h2 className="text-3xl font-semibold leading-tight text-white">Your books, bank and SARS returns in one place.</h2>
          <ul className="mt-6 space-y-3 text-forest-100">
            <li>• Upload invoices, receipts and statements; AI reads them for you.</li>
            <li>• Double-entry books and bank reconciliation that never force a balance.</li>
            <li>• VAT201, EMP201, IRP6, ITR12 and ITR14 prepared by a version-controlled tax engine.</li>
            <li>• You stay in control: nothing is posted, approved or submitted without a person.</li>
          </ul>
        </div>
        <p className="text-xs text-forest-300">TaxPilot does not log in to SARS eFiling and never asks for your eFiling password or OTP.</p>
      </aside>
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden"><Logo /></div>
          <h1 className="text-2xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
          <div className="mt-6">{children}</div>
          {footer && <div className="mt-6 text-sm text-slate-600">{footer}</div>}
        </div>
      </main>
    </div>
  );
}
