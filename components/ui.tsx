import Link from 'next/link';
import type { ReactNode } from 'react';

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, actions, className = '' }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <h2 className="font-semibold text-slate-800">{title}</h2>
          {actions}
        </div>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, href, tone = 'slate' }: { label: string; value: ReactNode; hint?: ReactNode; href?: string; tone?: 'slate' | 'green' | 'amber' | 'red' | 'blue' }) {
  const tones = {
    slate: 'text-slate-900', green: 'text-emerald-700', amber: 'text-orange-700', red: 'text-red-700', blue: 'text-sky-700',
  };
  const inner = (
    <div className="h-full rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-300">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tones[tone]}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}

const GREEN = 'bg-emerald-50 text-emerald-700 ring-emerald-200';
const ORANGE = 'bg-orange-50 text-orange-800 ring-orange-200';
const RED = 'bg-red-50 text-red-700 ring-red-200';
const BLUE = 'bg-sky-50 text-sky-800 ring-sky-200';
const GREY = 'bg-slate-100 text-slate-600 ring-slate-200';
const BADGE: Record<string, string> = {
  // generic
  ok: GREEN, active: GREEN, completed: GREEN, verified: GREEN, accepted: GREEN, resolved: GREEN, fact: GREEN, info: BLUE,
  warning: ORANGE, error: RED, estimate: ORANGE, assumption: GREY, open: ORANGE, dismissed: GREY, revoked: GREY, ended: GREY,
  unverified: ORANGE, superseded: GREY, demo: ORANGE, inactive: GREY, pending: ORANGE,
  // journals / invoices
  draft: ORANGE, posted: GREEN, reversed: GREY, discarded: GREY, paid: GREEN, void: GREY, overdue: RED, partially_paid: ORANGE,
  // documents
  uploaded: GREY, extracted: BLUE, needs_review: ORANGE, processed: GREEN, archived: GREY, failed: RED,
  // bank
  unmatched: ORANGE, suggested: BLUE, matched: GREEN, excluded: GREY, awaiting_post: BLUE,
  // tax returns
  validation: ORANGE, awaiting_approval: ORANGE, approved: BLUE, ready_for_submission: BLUE, submitted: BLUE, acknowledged: GREEN, rejected: RED, assessed: GREEN,
  upcoming: BLUE, due_soon: ORANGE, done: GREEN, disputed: RED,
};

export function Badge({ value, label }: { value: string; label?: string }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE[value] ?? GREY}`}>
      {label ?? value.replace(/_/g, ' ')}
    </span>
  );
}

export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
            {head.map((h, i) => <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
      {empty && <p className="px-3 py-6 text-center text-sm text-slate-500">Nothing to show.</p>}
    </div>
  );
}

export function Td({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <td className={`whitespace-nowrap px-3 py-2 align-top ${className}`}>{children}</td>;
}

export const inputCls =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-forest-600 focus:outline-none focus:ring-2 focus:ring-forest-200';
export const btn = 'inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-medium shadow-sm transition disabled:opacity-50';
export const btnPrimary = `${btn} bg-forest-800 text-white hover:bg-forest-900`;
export const btnSecondary = `${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
export const btnDanger = `${btn} bg-red-600 text-white hover:bg-red-700`;
export const link = 'text-forest-700 underline-offset-2 hover:underline';
export const btnSmall = 'inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';

export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`block ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={inputCls} />;
}
export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} {...props} className={inputCls} />;
}
export function Select({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={inputCls}>{children}</select>;
}

export function Pager({ page, pages, makeHref }: { page: number; pages: number; makeHref: (p: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="mt-4 flex items-center justify-between text-sm">
      <span className="text-slate-500">Page {page} of {pages}</span>
      <div className="flex gap-2">
        {page > 1 && <Link className={btnSecondary} href={makeHref(page - 1)}>← Previous</Link>}
        {page < pages && <Link className={btnSecondary} href={makeHref(page + 1)}>Next →</Link>}
      </div>
    </div>
  );
}

export function DL({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs uppercase tracking-wide text-slate-500">{k}</dt>
          <dd className="mt-0.5 text-slate-900">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'error' | 'ok'; children: ReactNode }) {
  const cls = { info: 'border-sky-200 bg-sky-50 text-sky-900', warning: 'border-orange-200 bg-orange-50 text-orange-900', error: 'border-red-200 bg-red-50 text-red-800', ok: 'border-emerald-200 bg-emerald-50 text-emerald-800' }[tone];
  return <div className={`mb-4 rounded-lg border px-4 py-3 text-sm ${cls}`}>{children}</div>;
}

export function Money({ cents, className = '' }: { cents: number | null | undefined; className?: string }) {
  if (cents == null) return <span className="text-slate-400">—</span>;
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const s = (abs / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return <span className={`tabular-nums ${neg ? 'text-red-700' : ''} ${className}`}>{neg ? '−' : ''}R&nbsp;{s}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-slate-500">{children}</p>;
}

export function Tabs({ items, current }: { items: { href: string; label: string; key: string }[]; current: string }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto border-b border-slate-200">
      {items.map((t) => (
        <Link key={t.key} href={t.href}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${t.key === current ? 'border-forest-700 text-forest-800' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
          {t.label}
        </Link>
      ))}
    </div>
  );
}
