'use client';
import { useState } from 'react';

type Row = { month: string; income: number; expenses: number; profit: number };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const R = (c: number) => `R ${(c / 100).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function niceMax(v: number) {
  if (v <= 0) return 100_00;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v)!;
}
const short = (c: number) => {
  const r = c / 100;
  return r >= 1e6 ? `R${(r / 1e6).toFixed(r % 1e6 ? 1 : 0)}m` : r >= 1e3 ? `R${(r / 1e3).toFixed(0)}k` : `R${r.toFixed(0)}`;
};

/** Income vs expenses per month (posted entries). Slot 1 blue = income, slot 2 orange = expenses. */
export function MonthlyChart({ rows }: { rows: Row[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const W = 720, H = 240, L = 56, B = 28, T = 12;
  const max = niceMax(Math.max(...rows.flatMap((r) => [r.income, r.expenses])));
  const slot = (W - L) / rows.length;
  const bw = Math.max(4, Math.min(18, (slot - 10) / 2));
  const y = (v: number) => T + (H - T - B) * (1 - Math.max(v, 0) / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const bar = (x: number, v: number, color: string) => {
    const top = y(v), base = y(0), h = base - top;
    if (h <= 0) return null;
    const r = Math.min(4, h, bw / 2);
    return <path d={`M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${base} Z`} fill={color} />;
  };
  return (
    <div className="relative">
      <div className="mb-2 flex flex-wrap items-center gap-4 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#257de0' }} />Income</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#f47230' }} />Expenses</span>
        <button type="button" onClick={() => setTable(!table)} className="ml-auto text-slate-500 underline-offset-2 hover:underline">{table ? 'Show chart' : 'Show as table'}</button>
      </div>
      {table ? (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-1">Month</th><th className="num">Income</th><th className="num">Expenses</th><th className="num">Profit</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.month} className="border-t border-slate-100"><td className="py-1">{label(r.month)}</td><td className="num">{R(r.income)}</td><td className="num">{R(r.expenses)}</td><td className="num">{R(r.profit)}</td></tr>)}</tbody>
        </table>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Monthly income and expenses" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth={1} />
              <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#666666">{short(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const x0 = L + i * slot + (slot - (bw * 2 + 2)) / 2;
            return (
              <g key={r.month}>
                {hover === i && <rect x={L + i * slot} y={T} width={slot} height={H - T - B} fill="#f1f5f9" />}
                {bar(x0, r.income, '#257de0')}
                {bar(x0 + bw + 2, r.expenses, '#f47230')}
                <text x={L + i * slot + slot / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="#666666">{label(r.month)}</text>
                <rect x={L + i * slot} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${label(r.month)}: income ${R(r.income)}, expenses ${R(r.expenses)}`} />
              </g>
            );
          })}
        </svg>
      )}
      {!table && hover != null && (
        <div className="pointer-events-none absolute top-8 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
          style={{ left: `min(calc(${((L + hover * slot + slot) / W) * 100}% + 8px), calc(100% - 180px))` }}>
          <div className="mb-1 font-semibold text-slate-800">{label(rows[hover].month)}</div>
          <div className="flex justify-between gap-4 text-slate-700"><span><span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: '#257de0' }} />Income</span><span className="tabular-nums">{R(rows[hover].income)}</span></div>
          <div className="flex justify-between gap-4 text-slate-700"><span><span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: '#f47230' }} />Expenses</span><span className="tabular-nums">{R(rows[hover].expenses)}</span></div>
          <div className="mt-1 flex justify-between gap-4 border-t border-slate-100 pt-1 font-medium text-slate-800"><span>Profit</span><span className="tabular-nums">{R(rows[hover].profit)}</span></div>
        </div>
      )}
    </div>
  );
}
