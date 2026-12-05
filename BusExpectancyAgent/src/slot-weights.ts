/*
 * Slot weights learned from revenue, re-learned every day.
 *
 * From terminal_daily_sales_reports (last 28 report days before the target day):
 *   revenue per bus in a slot = (Sivapurna amount + T44 Lite amount) / buses that stopped in it
 *   weight = 10 x (that slot's revenue per bus / best slot's revenue per bus), 1 decimal, at least 1
 * Report slots -> our tiers: 6-8 / 7-8 PM = Early, 8-9 + 9-10 PM = Peak, 10-11 + 11-12 = Normal, After 12 AM = Late.
 * A tier with fewer than MIN_BUSES buses in the window is too thin to trust (Early: 1-2 buses share
 * the whole evening's walk-in sales), so it keeps the Normal weight, as before.
 * No sales data at all -> the old hand-picked weights.
 */
import { addDays, Dataset, Tier } from './common';

export const DEFAULT_SLOT: Record<Tier, number> = { Peak: 10, Normal: 6, Early: 6, Late: 3 };
const WINDOW = 28;
const MIN_BUSES = 20;

const tierOfLabel = (label: string): Tier | null => {
  const l = label.replace(/\s/g, '').toUpperCase();
  if (l.startsWith('AFTER12')) return 'Late';
  if (l.startsWith('8-9') || l.startsWith('9-10')) return 'Peak';
  if (l.startsWith('10-11') || l.startsWith('11-12')) return 'Normal';
  if (/^[4-7]-[6-8]PM/.test(l)) return 'Early';
  return null;
};

export type SlotWeights = {
  weights: Record<Tier, number>;
  learned: boolean;
  from?: string; to?: string; days: number;
  perTier: Record<string, { buses: number; sales: number; perBus: number; weight: number; note: string }>;
};

export function learnSlotWeights(data: Dataset, D: string): SlotWeights {
  const start = addDays(D, -WINDOW);
  const days = (data.sales || []).filter((s) => s.day >= start && s.day < D);
  const tot: Record<Tier, { buses: number; sales: number }> = { Peak: { buses: 0, sales: 0 }, Normal: { buses: 0, sales: 0 }, Late: { buses: 0, sales: 0 }, Early: { buses: 0, sales: 0 } };
  for (const d of days) for (const s of d.slots) {
    if (s.kind !== 'night') continue;
    const t = tierOfLabel(s.label); if (!t) continue;
    tot[t].buses += Number(s.buses) || 0;
    tot[t].sales += (Number(s.amount) || 0) + (Number(s.lite_amount) || 0);
  }
  const ok = (t: Tier) => tot[t].buses >= MIN_BUSES;
  const perBus = (t: Tier) => (tot[t].buses ? tot[t].sales / tot[t].buses : 0);
  const best = Math.max(...(['Peak', 'Normal', 'Late', 'Early'] as Tier[]).filter(ok).map(perBus), 0);
  if (!days.length || !best) return { weights: { ...DEFAULT_SLOT }, learned: false, days: days.length, perTier: {} };

  const w = (t: Tier) => Math.max(1, Math.round((perBus(t) / best) * 100) / 10);
  const weights = { Peak: w('Peak'), Normal: w('Normal'), Late: w('Late'), Early: 0 } as Record<Tier, number>;
  for (const t of ['Peak', 'Normal', 'Late'] as Tier[]) if (!ok(t)) weights[t] = DEFAULT_SLOT[t];
  weights.Early = ok('Early') ? w('Early') : weights.Normal;
  const perTier: SlotWeights['perTier'] = {};
  for (const t of ['Peak', 'Normal', 'Late', 'Early'] as Tier[])
    perTier[t] = {
      buses: tot[t].buses, sales: Math.round(tot[t].sales), perBus: Math.round(perBus(t)), weight: weights[t],
      note: ok(t) ? `₹${Math.round(perBus(t))} per bus / best ₹${Math.round(best)} x 10` : t === 'Early' ? `only ${tot[t].buses} buses, too few; uses the Normal weight` : `only ${tot[t].buses} buses, too few; default kept`,
    };
  return { weights, learned: true, from: days[0].day, to: days[days.length - 1].day, days: days.length, perTier };
}
