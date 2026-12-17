'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';

type Msg = { role: 'user' | 'assistant'; text: string; drafts?: { kind: string; id: string; label: string }[]; agents?: string[] };

/** Minimal, safe markdown: paragraphs, bullets, **bold**, `code` and pipe tables. No HTML is interpreted. */
function Markdown({ text }: { text: string }) {
  const inline = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((p, i) =>
    p.startsWith('**') && p.endsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith('`') && p.endsWith('`') ? <code key={i} className="rounded bg-slate-100 px-1 text-[0.9em]">{p.slice(1, -1)}</code> : p);
  const blocks: ReactNode[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
        i++;
      }
      i--;
      blocks.push(<div key={i} className="my-2 overflow-x-auto"><table className="text-sm"><tbody>{rows.map((r, j) => <tr key={j} className={j === 0 ? 'font-semibold' : 'border-t border-slate-200'}>{r.map((c, k) => <td key={k} className="px-2 py-1">{inline(c)}</td>)}</tr>)}</tbody></table></div>);
    } else if (/^\s*[-*•]\s+/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*•]\s+/, ''));
      i--;
      blocks.push(<ul key={i} className="my-1 list-disc pl-5">{items.map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>);
    } else if (/^#{1,4}\s/.test(l)) blocks.push(<p key={i} className="mt-2 font-semibold">{inline(l.replace(/^#+\s/, ''))}</p>);
    else if (l.trim()) blocks.push(<p key={i} className="my-1">{inline(l)}</p>);
  }
  return <>{blocks}</>;
}

const STARTERS = [
  'What needs my attention this month?',
  'Explain my profit for the year so far and what changed.',
  'Prepare the VAT return for the last VAT period and explain the figures.',
  'Which bank transactions are still unmatched? Suggest how to categorise them.',
  'Am I close to the R1 million VAT registration threshold?',
];

export function Chat({ initial, conversationId: initialId, enabled }: { initial: Msg[]; conversationId: string | null; enabled: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>(initial);
  const [id, setId] = useState(initialId);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ behavior: 'smooth' }), [msgs, busy]);

  async function send(message: string) {
    if (!message.trim() || busy) return;
    setMsgs((m) => [...m, { role: 'user', text: message }]);
    setText(''); setBusy(true); setError('');
    try {
      const res = await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: id, message }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'The assistant could not answer.');
      setId(data.conversationId);
      setMsgs((m) => [...m, { role: 'assistant', text: data.reply, drafts: data.drafts, agents: data.agents }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The assistant could not answer.');
    } finally { setBusy(false); }
  }

  return (
    <div className="flex h-[calc(100vh-220px)] min-h-[420px] flex-col rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {!msgs.length && (
          <div className="mx-auto max-w-xl py-6 text-center">
            <p className="text-slate-600">Ask about your books, bank, reports, deadlines or tax returns. The assistant delegates to specialist agents and can prepare drafts – it never posts, approves or submits.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {STARTERS.map((s) => <button key={s} onClick={() => send(s)} disabled={!enabled} className="rounded-full border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50">{s}</button>)}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${m.role === 'user' ? 'bg-forest-800 text-white' : 'bg-slate-100 text-slate-800'}`}>
              {m.role === 'user' ? <p className="whitespace-pre-wrap">{m.text}</p> : <Markdown text={m.text} />}
              {!!m.drafts?.length && (
                <div className="mt-2 border-t border-slate-200 pt-2 text-xs">
                  <div className="font-medium">Drafts to review:</div>
                  {m.drafts.map((d) => <div key={d.id}><Link className="text-forest-700 underline" href={d.kind === 'invoice' ? `/invoices/${d.id}` : `/journals/${d.id}`}>{d.label || d.kind}</Link></div>)}
                </div>
              )}
              {!!m.agents?.length && <div className="mt-1 text-[11px] text-slate-500">Specialists: {m.agents.join(', ')}</div>}
            </div>
          </div>
        ))}
        {busy && <div className="text-sm text-slate-500">The specialists are working… this can take up to a minute.</div>}
        {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        <div ref={end} />
      </div>
      <form className="flex gap-2 border-t border-slate-200 p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} disabled={!enabled} placeholder={enabled ? 'Ask TaxPilot…' : 'The AI assistant is not configured on this server.'}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }}
          className="flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-forest-600 focus:outline-none focus:ring-2 focus:ring-forest-200" aria-label="Message" />
        <button disabled={busy || !text.trim() || !enabled} className="rounded-lg bg-forest-800 px-4 text-sm font-medium text-white hover:bg-forest-900 disabled:opacity-50">Send</button>
      </form>
    </div>
  );
}
