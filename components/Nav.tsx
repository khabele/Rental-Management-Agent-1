'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, useEffect } from 'react';
import { Logo } from './AuthShell';

export type NavItem = { href: string; label: string; icon: string; badge?: number };
export type NavGroup = { title?: string; items: NavItem[] };

const ICONS: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  chat: 'M4 5h16v11H8l-4 4z',
  doc: 'M6 2h9l5 5v15H6zM14 2v6h6',
  invoice: 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM8 8h8M8 12h8M8 16h5',
  book: 'M4 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-6M20 4v14h-6',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  bank: 'M3 10 12 4l9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18',
  asset: 'M3 7h18v13H3zM8 7V4h8v3',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  tax: 'M7 3h10l3 3v15H4V6zM9 13l6-6M9.5 7.5h.01M14.5 12.5h.01',
  check: 'M4 12l5 5L20 6',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
  users: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6M22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8',
  clock: 'M12 7v5l3 3M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
};

function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name] ?? ICONS.list} />
    </svg>
  );
}

export function Sidebar({ groups, header }: { groups: NavGroup[]; header: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  const nav = (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {groups.map((g, gi) => (
        <div key={gi}>
          {g.title && <div className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-forest-300/80">{g.title}</div>}
          <ul className="space-y-0.5">
            {g.items.map((it) => {
              const active = path === it.href || (it.href !== '/dashboard' && path.startsWith(it.href + '/')) || path === it.href.split('?')[0];
              return (
                <li key={it.href}>
                  <Link href={it.href}
                    className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${active ? 'bg-forest-700 text-white' : 'text-forest-100 hover:bg-forest-800 hover:text-white'}`}>
                    <Icon name={it.icon} />
                    <span className="flex-1">{it.label}</span>
                    {!!it.badge && <span className="rounded-full bg-orange-500 px-1.5 text-[11px] font-semibold text-white">{it.badge}</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
  return (
    <>
      <div className="no-print sticky top-0 z-30 flex items-center justify-between bg-forest-900 px-4 py-3 lg:hidden">
        <Link href="/dashboard"><Logo light /></Link>
        <button onClick={() => setOpen(!open)} aria-label="Menu" aria-expanded={open} className="rounded-md p-2 text-white hover:bg-forest-800">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2"><path d={open ? 'M6 6l12 12M18 6 6 18' : 'M4 7h16M4 12h16M4 17h16'} /></svg>
        </button>
      </div>
      {open && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={`no-print fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-forest-900 transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="hidden px-5 pb-2 pt-5 lg:block"><Link href="/dashboard"><Logo light /></Link></div>
        <div className="px-3 pt-3 lg:pt-2">{header}</div>
        {nav}
      </aside>
    </>
  );
}

export function OrgSwitcher({ orgs, current, action }: { orgs: { id: string; name: string; via: string }[]; current: string; action: (fd: FormData) => void }) {
  return (
    <form action={action} className="rounded-lg bg-forest-800 p-2">
      <label className="block px-1 text-[11px] uppercase tracking-wider text-forest-300">Organisation</label>
      <select name="org" defaultValue={current} onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="mt-1 w-full rounded-md border-0 bg-forest-900 px-2 py-1.5 text-sm text-white focus:ring-2 focus:ring-forest-400">
        {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}{o.via === 'client' ? ' (client)' : ''}</option>)}
      </select>
      <noscript><button className="mt-1 text-xs text-white">Switch</button></noscript>
    </form>
  );
}
