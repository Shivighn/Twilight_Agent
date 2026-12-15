/*
 * Stage 2 â€” the agent ("brain"). From the dataset and a day D (tonight), it
 * looks only at data BEFORE D and builds the priority set:
 *   1. Operator call â€” small/mid operator losing >= 50% of its regular buses, or gone 2+ weeks;
 *                      big operator declining; operator's peak (8-10 PM) buses dropping
 *   2. Call driver   â€” regular bus missed 2+ due-days (nobody asked / broken "coming" / stale reason /
 *                      not reachable 3+ times / commercial decision / route changed / driver resigned),
 *                      or a bus that moved out of a better slot
 *   +  Lost buses (gone 15-42 days, win-back list), and counts of new / one-off buses
 * Buses snoozed by a reason (leave, opposite route, halt, weekly, tomorrow) are listed, not ranked.
 * Every rule here is deterministic: the same input always gives the same list.
 *
 * Usage: npx ts-node --transpile-only scripts/t44-expectancy/2-agent.ts [YYYY-MM-DD]
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  addDays, addNormal, BIG_OPERATORS, Dataset, diffDays, HOLIDAYS, isNormal, median, normalGap,
  Reason, Tier, TIER_WEIGHT, tierOf, Visit, weekday,
} from './common';

// ---------- reasons: free text -> one kind ----------
export type ReasonKind =
  | 'not_reachable' | 'coming' | 'coming_tomorrow' | 'leave' | 'opposite_route' | 'halt' | 'weekly'
  | 'replacement' | 'commercial' | 'route_changed' | 'driver_resigned' | 'other';

// Whole words only: "money" is not Monday, "satisfied" is not Saturday.
const DAY_WORDS: [RegExp, number][] = [
  [/\bsun(d[a-z]{0,4})?\b/, 0], [/\bmon(day)?\b/, 1], [/\btue(s|sday)?\b/, 2], [/\bwed(nes ?day)?\b/, 3],
  [/\b(thu|thur|thurs|thursday|guruvar)\b/, 4], [/\bfri(day)?\b/, 5], [/\bsat(ur ?day|arday)?\b/, 6],
];

// A reason recorded for a day on which the bus DID come that day ("leave", "tomorrow", "opp", ...)
// was proved wrong by the bus itself, so it is never used: not for snoozing, scoring, promises or learning.
export function usableReasons(data: Dataset, D: string): Reason[] {
  const came = new Set(data.visits.filter((v) => v.day < D).map((v) => `${v.bus}|${v.day}`));
  return data.reasons.filter((r) => r.day < D && !came.has(`${r.bus}|${r.day}`));
}

export function classifyReason(code: string, note: string | null): { kind: ReasonKind; days?: number[]; snoozeDays?: number } {
  const n = (note ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const days = DAY_WORDS.filter(([re]) => re.test(n)).map(([, d]) => d);
  if (/resign/.test(n)) return { kind: 'driver_resigned' };
  if (code === 'cancelled' || code === 'financial_mismatch' || /manager|not to stop|not stop|won'?t stop|stopped coming|commission/.test(n))
    return { kind: 'commercial' };
  if (code === 'route_changed' || /route chang/.test(n)) return { kind: 'route_changed' };
  if (code === 'not_reachable' || code === 'not_lifting_calls' || /wrong num|not in use|not available|switch(ed)? off|not reachable|not lifting/.test(n))
    return { kind: 'not_reachable' };
  if (/leave|off duty/.test(n)) {
    const m = n.match(/(\d+)\s*(day|week)/);
    const snooze = m ? Number(m[1]) * (m[2] === 'week' ? 7 : 1) : 4;
    if (/bus will come|but bus/.test(n)) return { kind: 'coming' }; // driver on leave, bus still runs
    return { kind: 'leave', snoozeDays: Math.min(snooze, 30) };
  }
  // "only thursday and sunday", "every monday", "guruvar nd sunday" = a weekly bus;
  // a single day ("saturday", "will come on saturday") = a promise for that day.
  if (days.length && (days.length >= 2 || /only|every/.test(n)) && !/tomor|tomm|2mor/.test(n)) return { kind: 'weekly', days };
  if (/\bopp|opposite|other place|in bangalore/.test(n) || code === 'other_place') return { kind: 'opposite_route' };
  if (/hault|halt/.test(n)) return { kind: 'halt' };
  if (/other (vehicle|bus)|another (vehicle|bus)|special bus/.test(n)) return { kind: 'replacement' };
  if (/tomor|tomm|2mor/.test(n) || days.length) return { kind: 'coming_tomorrow' };
  if (code === 'driver_coming' || code === 'running_late' || /com|^\d{1,2}([.:]\d{2})?$|before \d/.test(n)) return { kind: 'coming' };
  return { kind: 'other' };
}

// ---------- output types ----------
export type BusProfile = {
  bus: string; op: string;
  category: 'regular' | 'new' | 'one_off' | 'occasional';
  visits28: number; visits42: number; firstSeen: string; lastSeen: string;
  cycle: number; missed: number; daysGone: number;
  usualMin: number; tier: Tier; driftFromMin?: number; driftToMin?: number; // set when it moved 60+ min later into a worse tier
  status: 'arrived_recently' | 'skipped_one' | 'stopping' | 'lost' | 'gone_long';
  reasonsSince: { day: string; kind: ReasonKind; note: string | null }[];
  snoozedUntil?: string; snoozeWhy?: string;
  promisedDay?: string; promiseNote?: string; // driver said "coming tomorrow" / "coming on <day>": the day it was promised for
};
export type Item = {
  action: 'Operator call' | 'Call driver';
  kind: string; // finer label: lost_operator, losing_fleet, nobody_asked, broken_promise, ...
  op: string; bus?: string;
  score: number; why: string;
  calc: string; // the score's arithmetic, written out
  points?: Record<string, number>;
  buses?: string[];
};
export type PrioritySet = {
  day: string;
  items: Item[];
  lostBuses: { bus: string; op: string; lastSeen: string; visits42: number; tier: Tier }[];
  snoozed: { bus: string; op: string; until: string; why: string }[];
  counts: { regular: number; newBuses: number; oneOff: number; occasional: number; skippedOne: number; snoozed: number };
  dataGaps: { day: string; reasons: number }[];
  profiles: Record<string, BusProfile>;
};

// ---------- the agent ----------
export function buildPriority(data: Dataset, D: string): PrioritySet {
  const visits = data.visits.filter((v) => v.day < D);
  const reasons = usableReasons(data, D); // before D, minus reasons for days the bus came anyway
  const byBus = new Map<string, Visit[]>();
  for (const v of visits) (byBus.get(v.bus) ?? byBus.set(v.bus, []).get(v.bus)!).push(v);
  const reasonsByBus = new Map<string, Reason[]>();
  for (const r of reasons) (reasonsByBus.get(r.bus) ?? reasonsByBus.set(r.bus, []).get(r.bus)!).push(r);

  const profiles: Record<string, BusProfile> = {};
  const snoozed: PrioritySet['snoozed'] = [];
  for (const [bus, vs] of byBus) {
    vs.sort((a, b) => (a.day < b.day ? -1 : 1));
    const days = vs.map((v) => v.day).filter(isNormal);
    if (!days.length) continue;
    const lastSeen = days[days.length - 1];
    const op = vs[vs.length - 1].op;
    const in42 = days.filter((d) => diffDays(d, D) <= 42).length;
    const in28 = days.filter((d) => diffDays(d, D) <= 28).length;
    const gaps = days.slice(1).map((d, i) => normalGap(days[i], d)).filter((g) => g >= 1 && g <= 10).slice(-8);
    const rs = (reasonsByBus.get(bus) ?? []).filter((r) => r.day > lastSeen).sort((a, b) => (a.day < b.day ? -1 : 1));
    const kinds = rs.map((r) => ({ day: r.day, ...classifyReason(r.code, r.note), note: r.note }));
    const weeklyNote = (reasonsByBus.get(bus) ?? []).map((r) => classifyReason(r.code, r.note)).find((k) => k.kind === 'weekly');
    let cycle = gaps.length >= 2 ? Math.min(7, Math.max(1, Math.round(median(gaps)))) : 2;
    if (weeklyNote) cycle = 7;
    const k = normalGap(lastSeen, D);
    const missed = Math.floor((k - 1) / cycle);
    const daysGone = diffDays(lastSeen, D);
    const mins = vs.map((v) => v.min);
    const usualMin = median(mins.slice(-10));
    // Time drift: last 4 visits vs the ones before, 60+ min later and into a lower-value tier.
    let driftFromMin: number | undefined, driftToMin: number | undefined;
    if (mins.length >= 8) {
      const before = median(mins.slice(0, -4)), now = median(mins.slice(-4));
      if (now - before >= 60 && TIER_WEIGHT[tierOf(now)] < TIER_WEIGHT[tierOf(before)]) { driftFromMin = before; driftToMin = now; }
    }
    const firstSeen = days[0];
    const category =
      diffDays(firstSeen, D) <= 14 ? 'new' : days.length <= 2 ? 'one_off' : in42 >= 4 ? 'regular' : 'occasional';
    const status =
      daysGone > 42 ? 'gone_long' : missed <= 0 ? 'arrived_recently' : missed === 1 ? 'skipped_one' : daysGone <= 14 ? 'stopping' : 'lost';
    const p: BusProfile = {
      bus, op, category, visits28: in28, visits42: in42, firstSeen, lastSeen, cycle, missed, daysGone,
      usualMin, tier: tierOf(usualMin), driftFromMin, driftToMin, status,
      reasonsSince: kinds.map((x) => ({ day: x.day, kind: x.kind, note: x.note })),
    };
    // Snooze by the latest reason, if it still covers D.
    const last = kinds[kinds.length - 1];
    if (last && status !== 'gone_long') {
      const until =
        last.kind === 'leave' ? addDays(last.day, last.snoozeDays ?? 4)
        : last.kind === 'opposite_route' ? addDays(last.day, 2)
        : last.kind === 'halt' ? addDays(last.day, 3)
        : last.kind === 'coming_tomorrow' ? addDays(last.day, last.days?.length ? ((last.days[0] - weekday(last.day) + 7) % 7 || 7) : 1)
        : last.kind === 'weekly' ? addDays(last.day, 7)
        : undefined;
      if (until && until >= D) {
        if (last.kind === 'coming_tomorrow') { p.promisedDay = until; p.promiseNote = last.note?.trim() || undefined; }
        p.snoozedUntil = until;
        p.snoozeWhy = last.kind.replace('_', ' ') + (last.note ? ` ("${last.note.trim()}")` : '');
        if (category === 'regular' && missed >= 2) snoozed.push({ bus, op, until, why: p.snoozeWhy });
      }
    }
    profiles[bus] = p;
  }

  const items: Item[] = [];
  const all = Object.values(profiles);
  const regulars = all.filter((p) => p.category === 'regular');
  const opsOf = new Map<string, BusProfile[]>();
  for (const p of regulars) (opsOf.get(p.op) ?? opsOf.set(p.op, []).get(p.op)!).push(p);
  const opSize = (op: string) => opsOf.get(op)?.length ?? 0;
  const opWeight = (op: string) => (BIG_OPERATORS.has(op) ? 2 : opSize(op) >= 10 ? 5 : 10);
  const opSizeLabel = (op: string) =>
    BIG_OPERATORS.has(op) ? 'big operator' : opSize(op) >= 10 ? `mid operator, ${opSize(op)} regular bus${opSize(op) === 1 ? "" : "es"}` : `small operator, ${opSize(op)} regular bus${opSize(op) === 1 ? "" : "es"}`;
  const cap = (raw: number) => (raw > 100 ? ` = ${Math.round(raw)}, capped at 100` : ` = ${Math.round(raw)}`);
  const rolledUp = new Set<string>();

  // ---- operator level ----
  const lastVisitOfOp = new Map<string, string>();
  const visitDaysOfOp = new Map<string, Set<string>>();
  for (const v of visits) {
    if (!lastVisitOfOp.has(v.op) || lastVisitOfOp.get(v.op)! < v.day) lastVisitOfOp.set(v.op, v.day);
    (visitDaysOfOp.get(v.op) ?? visitDaysOfOp.set(v.op, new Set()).get(v.op)!).add(v.day);
  }
  for (const [op, last] of lastVisitOfOp) {
    if (BIG_OPERATORS.has(op)) continue;
    const gone = diffDays(last, D);
    const nDays = visitDaysOfOp.get(op)!.size;
    const fleet = opsOf.get(op) ?? [];
    const lostBuses = fleet.filter((p) => p.status === 'stopping' || p.status === 'lost');
    if (gone > 14 && gone <= 42 && nDays >= 4) {
      rolledUp.add(op);
      const raw = 50 + nDays * 2 + (gone <= 21 ? 10 : 0);
      items.push({
        action: 'Operator call', kind: 'lost_operator', op,
        score: Math.min(100, raw),
        calc: `Base 50 + visit days ${nDays} x 2 = ${nDays * 2} + recency ${gone <= 21 ? '10 (gone 21 days or less)' : '0 (gone over 21 days)'}${cap(raw)}`,
        why: `No bus since ${last} (${gone} days); came on ${nDays} days before. Win-back call to the operator.`,
        buses: fleet.map((p) => p.bus),
      });
    } else if (fleet.length >= 3 && lostBuses.length / fleet.length >= 0.5) {
      rolledUp.add(op);
      const share = lostBuses.length / fleet.length;
      const fresh = Math.min(...lostBuses.map((p) => p.daysGone));
      const peakLost = lostBuses.filter((p) => p.tier === 'Peak').length;
      const raw = share * 50 + Math.min(lostBuses.length, 5) * 6 + (fresh <= 7 ? 10 : 5) + peakLost * 3;
      items.push({
        action: 'Operator call', kind: 'losing_fleet', op,
        score: Math.round(Math.min(100, raw)),
        calc: `Share stopped ${lostBuses.length}/${fleet.length} x 50 = ${(share * 50).toFixed(1)}` +
          ` + buses stopped ${Math.min(lostBuses.length, 5)}${lostBuses.length > 5 ? ` (${lostBuses.length}, max 5)` : ''} x 6 = ${Math.min(lostBuses.length, 5) * 6}` +
          ` + freshness ${fresh <= 7 ? 10 : 5} (latest stopped ${fresh} days ago)` +
          ` + peak buses lost ${peakLost} x 3 = ${peakLost * 3}${cap(raw)}`,
        why: `${fleet.length - lostBuses.length} of ${fleet.length} regular buses still coming` +
          (peakLost ? `; ${peakLost} lost bus${peakLost > 1 ? 'es were' : ' was'} peak (8-10 PM)` : '') + '. Talk to the operator, not each driver.',
        buses: lostBuses.map((p) => p.bus),
      });
    }
  }

  // Big operators: return rate on due-days, last 14 days vs the 14 before.
  const dueRate = (op: string, from: string, to: string) => {
    let due = 0, came = 0;
    for (const [bus, vs] of byBus) {
      if (vs[vs.length - 1].op !== op) continue;
      const ds = vs.map((v) => v.day).filter(isNormal);
      const set = new Set(ds);
      for (const d of ds) {
        const dd = addNormal(d, profiles[bus]?.cycle ?? 2);
        if (dd >= from && dd <= to && dd < D) { due++; if (set.has(dd)) came++; }
      }
    }
    return { due, rate: due ? came / due : NaN };
  };
  for (const op of BIG_OPERATORS) {
    if (!lastVisitOfOp.has(op)) continue;
    const now = dueRate(op, addDays(D, -14), addDays(D, -1)), before = dueRate(op, addDays(D, -28), addDays(D, -15));
    if (now.due >= 20 && before.due >= 20 && before.rate - now.rate >= 0.1)
      items.push({
        action: 'Operator call', kind: 'big_operator_declining', op, score: Math.round((before.rate - now.rate) * 100),
        calc: `Return rate drop: ${Math.round(before.rate * 100)}% (14 days before) - ${Math.round(now.rate * 100)}% (last 14 days) = ${Math.round((before.rate - now.rate) * 100)} points`,
        why: `Buses returning on their due day: ${Math.round(now.rate * 100)}% in the last 14 days vs ${Math.round(before.rate * 100)}% the 14 before.`,
      });
  }

  // Peak shift: an operator's peak visits in the last 7 days vs its weekly average of the 14 before.
  const peakCount = (op: string, from: string, to: string) =>
    visits.filter((v) => v.op === op && v.day >= from && v.day <= to && isNormal(v.day) && tierOf(v.min) === 'Peak').length;
  for (const op of lastVisitOfOp.keys()) {
    const now = peakCount(op, addDays(D, -7), addDays(D, -1));
    const normDays = (a: string, b: string) => { let n = 0; for (let d = a; d <= b; d = addDays(d, 1)) if (isNormal(d)) n++; return n; };
    const prevDays = normDays(addDays(D, -21), addDays(D, -8));
    const before = prevDays ? (peakCount(op, addDays(D, -21), addDays(D, -8)) / prevDays) * 7 : 0;
    if (before - now >= 2 && now <= before * 0.75)
      items.push({
        action: 'Operator call', kind: 'peak_shift', op, score: Math.round(Math.min(100, (before - now) * 8)),
        calc: `(usual ${before.toFixed(1)} peak buses a week - ${now} in the last 7 days) = ${(before - now).toFixed(1)} x 8${cap((before - now) * 8)}`,
        why: `Peak (8-10 PM) buses: ${now} in the last 7 days vs about ${Math.round(before)} a week before.`,
      });
  }

  // ---- bus level ----
  for (const p of regulars) {
    if (rolledUp.has(p.op)) continue;
    if (p.driftFromMin != null && p.status !== 'stopping' && p.status !== 'lost')
      items.push({
        action: 'Call driver', kind: 'time_shift', op: p.op, bus: p.bus, score: TIER_WEIGHT[tierOf(p.driftFromMin)] * 10 + opWeight(p.op),
        calc: `Old slot ${tierOf(p.driftFromMin)} weight ${TIER_WEIGHT[tierOf(p.driftFromMin)]} x 10 = ${TIER_WEIGHT[tierOf(p.driftFromMin)] * 10}` +
          ` + operator ${opWeight(p.op)} (${opSizeLabel(p.op)}) = ${TIER_WEIGHT[tierOf(p.driftFromMin)] * 10 + opWeight(p.op)}`,
        why: `Last 4 visits around ${fmtMin(p.driftToMin!)}, before that ${fmtMin(p.driftFromMin)} (moved out of ${tierOf(p.driftFromMin).toLowerCase()} slot).`,
      });
    if (p.status !== 'stopping' || p.snoozedUntil) continue;
    const rs = p.reasonsSince;
    const notReach = rs.filter((r) => r.kind === 'not_reachable').length;
    const commercial = rs.find((r) => r.kind === 'commercial' || r.kind === 'route_changed' || r.kind === 'driver_resigned');
    const lastPromise = [...rs].reverse().find((r) => r.kind === 'coming' || r.kind === 'coming_tomorrow');
    const lastR = rs[rs.length - 1];
    const points: Record<string, number> = {
      regularity: Math.round(Math.min(p.visits28 / 14, 1) * 30),
      loss_evidence: p.missed >= 4 ? 30 : p.missed === 3 ? 22 : 15,
      follow_up_gap: 0,
      freshness: p.daysGone <= 7 ? 10 : 5,
      operator: opWeight(p.op),
      slot: { Peak: 10, Normal: 6, Early: 6, Late: 3 }[p.tier],
    };
    let action: Item['action'] = 'Call driver', kind = '', why = '', gapWhy = '';
    if (commercial) {
      kind = commercial.kind;
      why = `${commercial.kind.replace('_', ' ')} on ${commercial.day}` + (commercial.note ? ` ("${commercial.note.trim()}")` : '');
      points.follow_up_gap = 20; gapWhy = commercial.kind.replace('_', ' ');
    } else if (notReach >= 3) {
      kind = 'driver_unreachable';
      why = `Driver not reachable ${notReach} times since ${p.lastSeen}`;
      points.follow_up_gap = 15; gapWhy = `not reachable ${notReach} times`;
    } else if (!rs.length) {
      kind = 'nobody_asked'; why = 'No reason recorded since it stopped'; points.follow_up_gap = 20; gapWhy = 'nobody asked';
    } else if (lastPromise && lastPromise === lastR) {
      kind = 'broken_promise'; why = `Said "${(lastPromise.note ?? 'coming').trim()}" on ${lastPromise.day}, did not come`; points.follow_up_gap = 20; gapWhy = 'said coming, did not come';
    } else if (diffDays(lastR.day, D) > 7) {
      kind = 'stale_reason'; why = `Last reason ${lastR.day} (${lastR.kind.replace('_', ' ')}), over a week old`; points.follow_up_gap = 10; gapWhy = 'last reason over a week old';
    } else {
      kind = 'reason_recorded'; why = `Last reason: ${lastR.kind.replace('_', ' ')} on ${lastR.day}`; gapWhy = 'fresh reason on record';
    }
    const raw = Object.values(points).reduce((a, b) => a + b, 0);
    items.push({
      action, kind, op: p.op, bus: p.bus, points, score: Math.round((raw / 110) * 100),
      calc: `Regularity ${points.regularity} (${p.visits28} visits in 28 days / 14 x 30${p.visits28 >= 14 ? ', max 30' : ''})` +
        ` + loss ${points.loss_evidence} (missed ${p.missed} trips)` +
        ` + follow-up ${points.follow_up_gap} (${gapWhy})` +
        ` + freshness ${points.freshness} (stopped ${p.daysGone} days ago)` +
        ` + operator ${points.operator} (${opSizeLabel(p.op)})` +
        ` + slot ${points.slot} (${p.tier}, usually ${fmtMin(p.usualMin)})` +
        ` = ${raw} / 110 x 100 = ${Math.round((raw / 110) * 100)}`,
      why: `${why}. Last seen ${p.lastSeen}, missed ${p.missed} due-days, usually ${fmtMin(p.usualMin)}, ${p.visits28} visits in 28 days.`,
    });
  }

  // Rank = score order across both call types (operator calls are not forced to the top).
  items.sort((a, b) => b.score - a.score ||
    (profiles[b.bus ?? '']?.visits28 ?? 0) - (profiles[a.bus ?? '']?.visits28 ?? 0) || (a.bus ?? a.op).localeCompare(b.bus ?? b.op));

  const lostBuses = regulars
    .filter((p) => p.status === 'lost' && !rolledUp.has(p.op))
    .sort((a, b) => TIER_WEIGHT[b.tier] * b.visits42 - TIER_WEIGHT[a.tier] * a.visits42 || a.bus.localeCompare(b.bus))
    .map((p) => ({ bus: p.bus, op: p.op, lastSeen: p.lastSeen, visits42: p.visits42, tier: p.tier }));

  // Data gaps: days in the last 14 whose recorded-reason count is far below normal.
  const perDay = new Map<string, number>();
  for (const r of reasons) perDay.set(r.day, (perDay.get(r.day) ?? 0) + 1);
  const recent = [...Array(28)].map((_, i) => addDays(D, -28 + i)).filter((d) => !HOLIDAYS.has(d));
  const typical = median(recent.map((d) => perDay.get(d) ?? 0));
  const dataGaps = recent.filter((d) => diffDays(d, D) <= 14 && (perDay.get(d) ?? 0) < typical * 0.25).map((d) => ({ day: d, reasons: perDay.get(d) ?? 0 }));

  return {
    day: D, items, lostBuses, snoozed, dataGaps, profiles,
    counts: {
      regular: regulars.length,
      newBuses: all.filter((p) => p.category === 'new').length,
      oneOff: all.filter((p) => p.category === 'one_off' && p.daysGone <= 42).length,
      occasional: all.filter((p) => p.category === 'occasional' && p.daysGone <= 42).length,
      skippedOne: regulars.filter((p) => p.status === 'skipped_one').length,
      snoozed: snoozed.length,
    },
  };
}

const fmtMin = (m: number) => {
  const h = (Math.floor(m / 60) + 4) % 24, mm = Math.round(m % 60);
  return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

if (require.main === module) {
  const data: Dataset = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'out', 'dataset.json'), 'utf8'));
  const D = process.argv[2] ?? addDays(data.to, 1);
  const set = buildPriority(data, D);
  fs.writeFileSync(path.join(__dirname, '..', 'out', `priority-${D}.json`), JSON.stringify({ ...set, profiles: undefined }, null, 1));
  const by = (a: string) => set.items.filter((i) => i.action === a).length;
  console.log(`priority-${D}.json: operator calls ${by('Operator call')}, call driver ${by('Call driver')}, lost buses ${set.lostBuses.length}, snoozed ${set.snoozed.length}`);
}

