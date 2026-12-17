'use client';
import { useActionState, useState, type ReactNode } from 'react';
import { postAllDrafts } from '@/app/actions/books';
import { btnPrimary } from './ui';

export function BulkPost({ rows, head, enabled }: { rows: { id: string; cells: ReactNode[] }[]; head: string[]; enabled: boolean }) {
  const [state, action, pending] = useActionState(postAllDrafts, undefined);
  const [sel, setSel] = useState<string[]>([]);
  const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  return (
    <form action={action}>
      {state?.error && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{state.error}</div>}
      {state?.ok && <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{state.ok}</div>}
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
            {enabled && <th className="px-3 py-2"><input type="checkbox" aria-label="Select all" checked={sel.length === rows.length && rows.length > 0} onChange={(e) => setSel(e.target.checked ? rows.map((r) => r.id) : [])} /></th>}
            {head.map((h) => <th key={h} className={`whitespace-nowrap px-3 py-2 font-medium ${h === 'Amount' ? 'text-right' : ''}`}>{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.id}>
                {enabled && <td className="px-3 py-2"><input type="checkbox" name="ids" value={r.id} checked={sel.includes(r.id)} onChange={() => toggle(r.id)} aria-label="Select" /></td>}
                {r.cells.map((c, i) => <td key={i} className={`px-3 py-2 align-top ${head[i] === 'Amount' ? 'text-right' : ''} ${head[i] === 'Description' ? '' : 'whitespace-nowrap'}`}>{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="px-3 py-6 text-center text-sm text-slate-500">Nothing to show.</p>}
      </div>
      {enabled && rows.length > 0 && <div className="mt-4"><button className={btnPrimary} disabled={!sel.length || pending}>{pending ? 'Posting…' : `Post ${sel.length || ''} selected`}</button></div>}
    </form>
  );
}
