'use client';
export function PrintButton({ label = 'Print / PDF' }: { label?: string }) {
  return <button type="button" onClick={() => window.print()} className="inline-flex rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">{label}</button>;
}
