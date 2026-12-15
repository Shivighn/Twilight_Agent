/*
 * Stage 3 â€” expectancy. From the dataset, the agent's priority set and a day D,
 * using only data BEFORE D, it predicts tonight:
 *   - each bus seen in the last 14 days: its chance of coming, usual time, slot, confidence;
 *   - new buses per operator (not listed by number);
 *   - totals with a range, per operator, per slot, and the 8-10 PM peak;
 *   - likely missed buses (due tonight, chance under 40%), each with its agent action.
 *
 * The chance (analysis doc, section 6.2):
 *   operator base rate for "k days since last visit" (recency-weighted, 14-day half-life, 42-day lookback,
 *   holidays left out), times the bus's own due-day record blended with the operator's (worth 4 due-days),
 *   then today's recorded reason if any (halt 9%, coming 70%, opposite route / leave 37%),
 *   and the agent's view: a snoozed bus keeps at most 10%, a bus its operator lost or gone 15+ days 3%.
 *
 * Usage: npx ts-node --transpile-only scripts/t44-expectancy/3-expectancy.ts [YYYY-MM-DD]
 */
import * as fs from 'fs';
import * as path from 'path';
import { addDays, addNormal, Dataset, diffDays, HOLIDAYS, isNormal, median, normalGap, SLOTS, slotOf, tierOf, weekday } from './common';
import { buildPriority, classifyReason, PrioritySet, usableReasons } from './2-agent';

export type BusChance = {
  bus: string; op: string; chance: number; usualMin: number; slot: number; confidence: 'High' | 'Medium' | 'Low';
  due: boolean; daysSince: number; why: string; action?: string; actionKind?: string;
  calc: string; // how the chance was worked out, in words
};
export type Expectancy = {
  day: string;
  total: number; low: number; high: number; fromKnown: number; fromNew: number;
  peak: number; peakLow: number; peakHigh: number;
  bySlot: number[]; byOp: { op: string; expected: number; known: number; newBuses: number; likelyMissed: number }[];
  buses: BusChance[];
  likelyMissed: BusChance[];
};

const HALF_LIFE = 14, LOOKBACK = 42, PRIOR_DUE_DAYS = 4, POOL = 3;
const w = (day: string, D: string) => Math.pow(0.5, diffDays(day, D) / HALF_LIFE);

export function buildExpectancy(data: Dataset, pri: PrioritySet, D: string): Expectancy {
  const visits = data.visits.filter((v) => v.day < D && isNormal(v.day));
  const daysWith = new Map<string, Set<string>>(); // day -> buses
  const opOf = new Map<string, string>();
  const minsOf = new Map<string, number[]>();
  for (const v of visits) {
    (daysWith.get(v.day) ?? daysWith.set(v.day, new Set()).get(v.day)!).add(v.bus);
    opOf.set(v.bus, v.op);
    (minsOf.get(v.bus) ?? minsOf.set(v.bus, []).get(v.bus)!).push(v.min);
  }
  const histDays = [...daysWith.keys()].sort();
  const cycleOf = (bus: string) => pri.profiles[bus]?.cycle ?? 2;
  const start = addDays(D, -LOOKBACK);

  // Walk the days in order, keeping each bus's last visit: operator rate by k, and new buses per operator.
  const last = new Map<string, string>();
  const rate = new Map<string, { hit: number; n: number }>(); // `${op}|${k}` and `*|${k}`
  const newW = new Map<string, number>(); // op -> weighted new buses
  const newHour = new Map<string, number[]>(); // op -> slot counts of all its visits (for spreading new buses)
  let dayW = 0;
  for (const d of histDays) {
    const came = daysWith.get(d)!;
    // The day right after a holiday breaks every rhythm (a bus seen 6 Nov and 10 Nov would count as
    // "came the next day"), so it is not used to learn rates; it is still predicted and scored.
    const afterHoliday = HOLIDAYS.has(addDays(d, -1));
    if (d >= start) {
      const wt = w(d, D);
      if (!afterHoliday) for (const [bus, l] of last) {
        const k = normalGap(l, d);
        if (k < 1 || k > 14) continue;
        const op = opOf.get(bus)!, hit = came.has(bus) ? wt : 0;
        // Keyed by the bus's own cycle too: "3 days since" means due for a 3-day bus, a skip for a 2-day bus.
        const c = cycleOf(bus);
        for (const key of [`${op}|${c}|${k}`, `*|${c}|${k}`, `*|${k}`]) {
          const r = rate.get(key) ?? { hit: 0, n: 0 };
          r.hit += hit; r.n += wt; rate.set(key, r);
        }
      }
      if (diffDays(d, D) <= 14) {
        dayW += wt;
        for (const bus of came) {
          const l = last.get(bus);
          if (!l || normalGap(l, d) > 14) newW.set(opOf.get(bus)!, (newW.get(opOf.get(bus)!) ?? 0) + wt);
        }
      }
    }
    for (const bus of came) last.set(bus, d);
  }
  for (const v of visits) {
    if (diffDays(v.day, D) > LOOKBACK) continue;
    const a = newHour.get(v.op) ?? newHour.set(v.op, [0, 0, 0, 0, 0, 0]).get(v.op)!;
    a[slotOf(v.min)]++;
  }
  // Operator rate for a bus of cycle c, k days since its last visit, pooled towards all operators' rate
  // for that cycle (worth POOL bus-days), which is itself pooled towards the rate for k alone.
  const pOp = (op: string, c: number, k: number) => {
    const any = rate.get(`*|${k}`) ?? { hit: 0, n: 0 };
    const base = any.n ? any.hit / any.n : 0.05;
    const all = rate.get(`*|${c}|${k}`) ?? { hit: 0, n: 0 };
    const prior = (all.hit + base * POOL) / (all.n + POOL);
    const r = rate.get(`${op}|${c}|${k}`) ?? { hit: 0, n: 0 };
    return (r.hit + prior * POOL) / (r.n + POOL);
  };

  // "Coming tomorrow" promises: how often a bus that did NOT come on the day
  // and promised a later day actually came on that promised day. Learned
  // from the last LOOKBACK days before D, re-learned every run, pulled
  // towards PROMISE_PRIOR (worth PROMISE_PRIOR_N promises) while data is thin.
  const PROMISE_PRIOR = 0.25, PROMISE_PRIOR_N = 10;
  const cameOn = new Set(visits.map((v) => `${v.bus}|${v.day}`));
  let promises = 0, kept = 0;
  for (const r of usableReasons(data, D)) {
    if (diffDays(r.day, D) > LOOKBACK) continue;
    const c = classifyReason(r.code, r.note);
    if (c.kind !== 'coming_tomorrow' || cameOn.has(`${r.bus}|${r.day}`)) continue;
    const P = addDays(r.day, c.days?.length ? ((c.days[0] - weekday(r.day) + 7) % 7 || 7) : 1);
    if (P >= D || !isNormal(P)) continue; // promised day not over yet / holiday
    promises++;
    // Kept = came on the promised day or earlier (a bus that comes a day early kept its word too).
    for (let d = addDays(r.day, 1); d <= P; d = addDays(d, 1)) if (cameOn.has(`${r.bus}|${d}`)) { kept++; break; }
  }
  const promiseRate = (kept + PROMISE_PRIOR * PROMISE_PRIOR_N) / (promises + PROMISE_PRIOR_N);

  // Tonight's reasons, recorded for day D itself.
  const tonight = new Map<string, ReturnType<typeof classifyReason>>();
  for (const r of data.reasons) if (r.day === D) tonight.set(r.bus, classifyReason(r.code, r.note));
  const action = new Map<string, { action: string; kind: string }>();
  for (const it of pri.items) {
    if (it.bus) action.set(it.bus, { action: it.action, kind: it.kind });
    if (it.action === 'Operator call') for (const b of it.buses ?? []) action.set(b, { action: it.action, kind: it.kind });
  }

  const buses: BusChance[] = [];
  for (const [bus, l] of last) {
    const k = normalGap(l, D);
    if (k < 1 || k > 14) continue;
    const op = opOf.get(bus)!;
    const prof = pri.profiles[bus];
    const cycle = prof?.cycle ?? 2;
    // The bus's own record on its due-days (cycle after each visit), recency-weighted.
    const own = [...new Set(visits.filter((v) => v.bus === bus).map((v) => v.day))].sort();
    const ownSet = new Set(own);
    let hit = 0, n = 0, dueDays = 0;
    for (const d of own) {
      const due = addNormal(d, cycle);
      if (due >= D || diffDays(due, D) > LOOKBACK) continue;
      const wt = w(due, D);
      n += wt; dueDays++;
      if (ownSet.has(due)) hit += wt;
    }
    const opDue = pOp(op, cycle, cycle);
    const ownRate = (PRIOR_DUE_DAYS * opDue + hit) / (PRIOR_DUE_DAYS + n);
    const opNow = pOp(op, cycle, k), mult = opDue > 0 ? ownRate / opDue : 1;
    let p = Math.min(0.97, Math.max(0.01, opNow * mult));
    const pc = (x: number) => Math.round(x * 100) + '%';
    let calc = `Step 1, operator history: ${op} buses that run every ${cycle} day${cycle > 1 ? 's' : ''} and were last seen ${k} day${k > 1 ? 's' : ''} ago came back ${pc(opNow)} of the time. ` +
      `Step 2, own record: on its due days this bus came ${hit.toFixed(1)} of ${n.toFixed(1)} (recent days count more), blended with 4 typical due days = ${pc(ownRate)}, vs ${pc(opDue)} for a typical ${op} bus, so x${mult.toFixed(2)}. ` +
      `Chance = ${pc(opNow)} x ${mult.toFixed(2)} = ${pc(opNow * mult)}` + (opNow * mult > 0.97 ? ', capped at 97%' : opNow * mult < 0.01 ? ', floor 1%' : '') + '.';
    let why = `${k} day${k > 1 ? 's' : ''} since last visit`;
    const r = tonight.get(bus);
    if (r) {
      const set = { halt: 0.09, coming: 0.7, coming_tomorrow: 0.2, opposite_route: 0.37, leave: 0.37, not_reachable: undefined } as Record<string, number | undefined>;
      if (set[r.kind] != null) { p = set[r.kind]!; why = `reason tonight: ${r.kind.replace('_', ' ')}`; calc += ` Reason recorded for tonight (${r.kind.replace('_', ' ')}) sets it to ${pc(p)}.`; }
    }
    const a = action.get(bus);
    const promisedTonight = prof?.promisedDay === D && !r;
    if (promisedTonight) {
      // Tonight is the day the driver promised: expected, at the learned promise-kept rate (not the snooze cap).
      p = promiseRate;
      why = `promised to come today` + (prof!.promiseNote ? ` ("${prof!.promiseNote}")` : '');
      calc += ` Driver promised tonight` + (prof!.promiseNote ? ` ("${prof!.promiseNote}")` : '') +
        `: promises like this were kept ${kept} of ${promises} times in the last ${LOOKBACK} days, blended with ${pc(PROMISE_PRIOR)} worth ${PROMISE_PRIOR_N} promises = ${pc(promiseRate)}.`;
    } else if (prof?.snoozedUntil && prof.snoozedUntil >= D && !r) { p = Math.min(p, 0.1); why = `snoozed: ${prof.snoozeWhy}`; calc += ` Snoozed by a recorded reason (${prof.snoozeWhy}) until ${prof.snoozedUntil}, so capped at 10%.`; }
    if (a?.action === 'Operator call') { p = Math.min(p, 0.03); why = `operator ${a.kind.replace('_', ' ')}`; calc += ` Its operator has an operator call (${a.kind.replace('_', ' ')}), so capped at 3%.`; }
    const usualMin = median((minsOf.get(bus) ?? []).slice(-10));
    buses.push({
      bus, op, chance: p, usualMin, slot: slotOf(usualMin),
      confidence: dueDays >= 8 ? 'High' : dueDays >= 3 ? 'Medium' : 'Low',
      // Due tonight by its own rhythm: one cycle since its last visit, or two after a single skip.
      due: k === cycle || k === 2 * cycle, daysSince: k, why, action: a?.action, actionKind: a?.kind, calc,
    });
  }
  buses.sort((a, b) => a.usualMin - b.usualMin || a.bus.localeCompare(b.bus));

  // Totals.
  const bySlot = [0, 0, 0, 0, 0, 0];
  const ops = new Map<string, { known: number; newBuses: number; likelyMissed: number }>();
  const opRow = (op: string) => ops.get(op) ?? ops.set(op, { known: 0, newBuses: 0, likelyMissed: 0 }).get(op)!;
  let varSum = 0, peakVar = 0;
  for (const b of buses) {
    bySlot[b.slot] += b.chance;
    opRow(b.op).known += b.chance;
    varSum += b.chance * (1 - b.chance);
    if (b.slot === 1 || b.slot === 2) peakVar += b.chance * (1 - b.chance);
  }
  let fromNew = 0, peakNew = 0;
  for (const [op, nw] of newW) {
    const perDay = dayW ? nw / dayW : 0;
    fromNew += perDay;
    opRow(op).newBuses += perDay;
    const h = newHour.get(op) ?? [0, 0, 1, 0, 0, 0];
    const tot = h.reduce((x, y) => x + y, 0) || 1;
    h.forEach((c, i) => { bySlot[i] += (perDay * c) / tot; if (i === 1 || i === 2) peakNew += (perDay * c) / tot; });
  }
  varSum += fromNew; peakVar += peakNew;
  const likelyMissed = buses.filter((b) => b.due && b.chance < 0.4)
    .sort((a, b) => (tierOf(a.usualMin) === 'Peak' ? 0 : 1) - (tierOf(b.usualMin) === 'Peak' ? 0 : 1) || a.chance - b.chance);
  for (const b of likelyMissed) opRow(b.op).likelyMissed++;
  const fromKnown = buses.reduce((x, b) => x + b.chance, 0);
  const total = fromKnown + fromNew, sd = Math.sqrt(varSum);
  const peak = bySlot[1] + bySlot[2], psd = Math.sqrt(peakVar);
  return {
    day: D, total, low: Math.max(0, total - 2 * sd), high: total + 2 * sd, fromKnown, fromNew,
    peak, peakLow: Math.max(0, peak - 2 * psd), peakHigh: peak + 2 * psd, bySlot,
    byOp: [...ops].map(([op, r]) => ({ op, expected: r.known + r.newBuses, ...r })).sort((a, b) => b.expected - a.expected),
    buses, likelyMissed,
  };
}

// What actually happened on D, from the dataset (for backtests).
export function actualOf(data: Dataset, D: string) {
  const vs = data.visits.filter((v) => v.day === D);
  const bySlot = [0, 0, 0, 0, 0, 0];
  const byOp = new Map<string, number>();
  for (const v of vs) { bySlot[slotOf(v.min)]++; byOp.set(v.op, (byOp.get(v.op) ?? 0) + 1); }
  return { total: vs.length, bySlot, peak: bySlot[1] + bySlot[2], byOp, buses: new Set(vs.map((v) => v.bus)) };
}

if (require.main === module) {
  const data: Dataset = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'out', 'dataset.json'), 'utf8'));
  const D = process.argv[2] ?? addDays(data.to, 1);
  const e = buildExpectancy(data, buildPriority(data, D), D);
  fs.writeFileSync(path.join(__dirname, '..', 'out', `expectancy-${D}.json`), JSON.stringify(e, null, 1));
  console.log(`expectancy-${D}.json: ${e.total.toFixed(1)} buses (${e.low.toFixed(0)}-${e.high.toFixed(0)}), peak ${e.peak.toFixed(1)}, slots ${e.bySlot.map((x, i) => SLOTS[i] + ' ' + x.toFixed(1)).join(', ')}, likely missed ${e.likelyMissed.length}`);
}

