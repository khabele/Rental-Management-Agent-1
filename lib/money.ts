// Money helpers. All amounts are integer cents (ZAR) to avoid floating-point drift.

/** Parse user input like "R 1 234,50", "1,234.50", "-250" into cents. Returns null if not a number. */
export function parseMoney(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;
  let s = String(input ?? '').trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/^R\s*/i, '').replace(/ZAR/i, '').replace(/[\s\u00a0']/g, '');
  if (s.endsWith('-')) { negative = true; s = s.slice(0, -1); }
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
  if (s.endsWith('CR') || s.endsWith('Cr')) s = s.slice(0, -2);
  else if (/DR$/i.test(s)) { negative = !negative; s = s.slice(0, -2); }
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) {
    // comma is the decimal separator when followed by 1-2 digits, otherwise a thousands separator
    s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else {
    s = s.replace(/,/g, '');
  }
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null;
  const cents = Math.round(Number(s) * 100);
  return negative ? -cents : cents;
}

export function formatMoney(cents: number | null | undefined, opts: { symbol?: boolean; blankZero?: boolean } = {}): string {
  if (cents == null) return '—';
  if (opts.blankZero && cents === 0) return '';
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const rands = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const s = `${opts.symbol === false ? '' : 'R '}${rands}.${String(abs % 100).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

export const toRands = (cents: number) => cents / 100;

/** Round half away from zero to whole cents. */
export function roundCents(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

/** VAT included in a VAT-inclusive amount, for a rate in basis points (1500 = 15%). */
export function vatFromInclusive(inclusiveCents: number, rateBp: number): number {
  if (rateBp === 0) return 0;
  return roundCents((inclusiveCents * rateBp) / (10000 + rateBp));
}
/** VAT on an exclusive amount. */
export function vatOnExclusive(exclusiveCents: number, rateBp: number): number {
  return roundCents((exclusiveCents * rateBp) / 10000);
}
