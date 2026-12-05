/*
 * Shared pieces of the Terminal 44 expectancy prototype (see run.ts).
 * Days are business days as 'YYYY-MM-DD' strings (4 AM to 4 AM, IST).
 * Arrival times are minutes since 4 AM (so 8 PM = 960, midnight = 1200).
 */

export type Visit = { bus: string; op: string; day: string; min: number };
export type Reason = { bus: string; day: string; code: string; note: string | null };
export type Dataset = {
  from: string;
  to: string; // last business day in the data
  generatedAt: string;
  operators: Record<string, string>; // operator key -> display name
  visits: Visit[];
  reasons: Reason[];
  sales?: SalesDay[]; // terminal_daily_sales_reports, used to learn slot weights
};
export type SalesSlot = { kind: string; label: string; buses: number | null; amount: number; lite_amount?: number };
export type SalesDay = { day: string; slots: SalesSlot[] };

// Mass holidays: not counted when working out gaps, due-days or rates.
export const HOLIDAYS = new Set(['2026-11-07', '2026-11-08', '2026-11-09']);

// Big operators: their losses are network decisions, so they are watched, not chased.
export const BIG_OPERATORS = new Set(['flixbus', 'ksrtc', 'tgsrtc', 'intrcitysmartbus', 'apsrtc', 'kkrtc']);

// ---------- days ----------
const toDate = (d: string) => new Date(d + 'T00:00:00Z');
const toDay = (t: Date) => t.toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => {
  const t = toDate(d);
  t.setUTCDate(t.getUTCDate() + n);
  return toDay(t);
};
export const diffDays = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000);
export const isNormal = (d: string) => !HOLIDAYS.has(d);
// Non-holiday days in (a, b]: "how many real days later is b than a".
export const normalGap = (a: string, b: string) => {
  let n = 0;
  for (let d = addDays(a, 1); d <= b; d = addDays(d, 1)) if (isNormal(d)) n++;
  return n;
};
// The day `n` non-holiday days after `a`.
export const addNormal = (a: string, n: number) => {
  let d = a;
  while (n > 0) {
    d = addDays(d, 1);
    if (isNormal(d)) n--;
  }
  return d;
};
export const dayRange = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
export const weekday = (d: string) => toDate(d).getUTCDay(); // 0 = Sunday
export const fmtDay = (d: string) =>
  toDate(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// ---------- operators ----------
const OP_ALIASES: Record<string, string> = { intercity: 'intrcitysmartbus', intrcity: 'intrcitysmartbus', apstrc: 'apsrtc' };
// "Vikram travels" / "Vikram", "MYTHRI" / "Mythri", "Intercity" / "IntrCity SmartBus" -> one key.
export const opKey = (name: string) => {
  let k = (name || 'unknown').toLowerCase().replace(/[^a-z0-9]/g, '');
  k = k.replace(/(travels|travel|tours|tour)$/, '') || k;
  return OP_ALIASES[k] ?? k;
};

// ---------- slots ----------
export const SLOTS = ['Before 8 PM', '8-9 PM', '9-10 PM', '10-11 PM', '11 PM-12 AM', 'After 12 AM'] as const;
export const slotOf = (min: number) => {
  const h = Math.floor(min / 60) + 4; // clock hour, 4..27
  if (h < 20) return 0;
  if (h === 20) return 1;
  if (h === 21) return 2;
  if (h === 22) return 3;
  if (h === 23) return 4;
  return 5;
};
export type Tier = 'Peak' | 'Normal' | 'Late' | 'Early';
export const tierOf = (min: number): Tier => {
  const s = slotOf(min);
  return s === 1 || s === 2 ? 'Peak' : s === 3 || s === 4 ? 'Normal' : s === 5 ? 'Late' : 'Early';
};
// Agreed weights: peak 3, normal 2, late 1 (before 8 PM counted as normal).
export const TIER_WEIGHT: Record<Tier, number> = { Peak: 3, Normal: 2, Late: 1, Early: 2 };
export const fmtTime = (min: number) => {
  const h = (Math.floor(min / 60) + 4) % 24, m = Math.round(min % 60);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b), i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};

