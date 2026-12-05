/*
 * Stage 4: the final call list (no chance cut-off), same logic as the saved "no cut-off" artifact.
 *   Start: FleetZen's list (seen on D-2 / D-4 / D-6) + every bus our model tracks (seen in the last 14 days).
 *   Leave out: arrived last night (holidays skipped), snoozed by a reason, new in its first 5 days.
 *   Operator losing most of its fleet / lost operator -> its buses go under that operator call.
 *   Every other bus -> driver call, scored: priority (regularity, missed, follow-up, freshness) + slot + operator weight.
 * Needs out/dataset.json and out/expectancy-<D>.json (run `npm run run` or `ts-node src/run.ts <D>` first).
 * Writes out/calllist-<D>.json and out/calllist-<D>.sql (paste the .sql into the Supabase SQL editor).
 *
 * Usage: npx ts-node --transpile-only src/4-call-list.ts [YYYY-MM-DD]
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildPriority } from './2-agent';
import { addDays, BIG_OPERATORS, Dataset, diffDays, normalGap } from './common';
import { CALLABLE_OPERATORS, NOT_ALLOWED_WHY } from './callable-operators';
import { learnSlotWeights } from './slot-weights';

const OUT = path.join(__dirname, '..', 'out');
const data: Dataset = JSON.parse(fs.readFileSync(path.join(OUT, 'dataset.json'), 'utf8'));
const D = process.argv[2] ?? addDays(data.to, 1);
const expFile = path.join(OUT, `expectancy-${D}.json`);
if (!fs.existsSync(expFile)) {
  console.error(`Missing ${expFile}. Run first: npx ts-node --transpile-only src/run.ts ${D}`);
  process.exit(1);
}
const e = JSON.parse(fs.readFileSync(expFile, 'utf8'));
const set = buildPriority(data, D);
const P = set.profiles;
const opName = (c: string) => (data as any).operators?.[c] || c;
const fmt = (m: number) => { const h = (Math.floor(m / 60) + 4) % 24, mm = Math.round(m % 60); return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const chance = new Map<string, any>(e.buses.map((b: any) => [b.bus, b]));

// FleetZen's list: every bus seen on D-2, D-4 or D-6, once, by its last of those days
const check = [addDays(D, -2), addDays(D, -4), addDays(D, -6)];
const fz = new Map<string, string>();
for (const v of data.visits) if (check.includes(v.day) && (!fz.has(v.bus) || v.day > fz.get(v.bus)!)) fz.set(v.bus, v.day);
const fzLabel = (b: string) => (!fz.has(b) ? null : fz.get(b) === check[0] ? 'Arrived 2d ago' : `Missed (last ${fz.get(b)!.slice(8)}-${fz.get(b)!.slice(5, 7)})`);

const start = new Set<string>([...fz.keys(), ...e.buses.map((b: any) => b.bus)]);
for (const k of Object.keys(CALLABLE_OPERATORS)) if (!(data as any).operators?.[k]) console.warn(`WARNING: callable operator "${k}" not found in the data; check src/callable-operators.ts`);
const callable = (op: string) => op in CALLABLE_OPERATORS;
const allOpItems = set.items.filter((i) => i.action === 'Operator call');
// Only operators on the callable list get an operator call.
const opItems = allOpItems.filter((i) => callable(i.op));
const isFleet = (i: any) => i.kind === 'losing_fleet' || i.kind === 'lost_operator';
const rolled = new Map(opItems.filter(isFleet).map((i) => [i.op, i]));
// Flagged for fleet loss but not callable -> their buses become driver calls.
const blocked = new Map(allOpItems.filter((i) => isFleet(i) && !callable(i.op)).map((i) => [i.op, i]));
const droppedOps = allOpItems.filter((i) => !callable(i.op)).map((i) => ({ op: i.op, opName: opName(i.op), kind: i.kind, score: i.score }));

const regularsOf = new Map<string, number>();
for (const p of Object.values(P)) if (p.category === 'regular') regularsOf.set(p.op, (regularsOf.get(p.op) || 0) + 1);
const opWeight = (op: string) => (BIG_OPERATORS.has(op) ? 2 : (regularsOf.get(op) || 0) >= 10 ? 5 : 10);
const opLabel = (op: string) => (BIG_OPERATORS.has(op) ? 'big operator' : `${(regularsOf.get(op) || 0) >= 10 ? 'mid' : 'small'} operator, ${regularsOf.get(op) || 0} regular buses`);
// Slot weights learned from the sales report (revenue per bus per slot), re-learned for every day.
const SW = learnSlotWeights(data, D);
const SLOT: Record<string, number> = SW.weights;
const slotWhy = (tier: string) => (SW.learned ? `, ₹${SW.perTier[tier].perBus}/bus in sales` : ', default weight');
console.log(SW.learned ? `Slot weights from ${SW.days} sales days (${SW.from} to ${SW.to}): ${Object.entries(SW.weights).map(([t, w]) => `${t} ${w}`).join(', ')}` : `No sales data before ${D}; default slot weights ${JSON.stringify(SW.weights)}`);

const rows: any[] = [];
for (const bus of start) {
  const p = P[bus]; if (!p) continue;
  const m = chance.get(bus);
  const k = normalGap(p.lastSeen, D);
  const base = {
    bus, op: p.op, opName: opName(p.op), fz: fzLabel(bus), chance: m ? Math.round(m.chance * 100) : null, ccalc: m ? m.calc : null,
    time: fmt(p.usualMin), tier: p.tier, k, daysGone: p.daysGone, cycle: p.cycle, missed: Math.max(0, p.missed), v28: p.visits28,
    firstSeen: p.firstSeen, lastSeen: p.lastSeen,
  };
  // ---- leave-outs
  if (k <= 1) { rows.push({ ...base, out: 'arrived', outWhy: p.daysGone <= 1 ? `Arrived last night (${p.lastSeen.slice(8)}-${p.lastSeen.slice(5, 7)})` : `Last came ${p.lastSeen}; only holiday nights missed since` }); continue; }
  if (p.snoozedUntil) { rows.push({ ...base, out: 'snoozed', outWhy: `Snoozed till ${p.snoozedUntil}: ${p.snoozeWhy}` }); continue; }
  if (diffDays(p.firstSeen, D) <= 5) { rows.push({ ...base, out: 'new', outWhy: `New bus, first seen ${p.firstSeen} (${diffDays(p.firstSeen, D)} days ago)` }); continue; }
  // ---- operator call (losing fleet / lost operator)
  if (rolled.has(p.op)) { const it = rolled.get(p.op)!; rows.push({ ...base, call: 'Operator call', opKind: it.kind, score: it.score, calc: it.calc }); continue; }
  // ---- driver call
  const rs = p.reasonsSince;
  const notReach = rs.filter((r) => r.kind === 'not_reachable').length;
  const commercial = rs.find((r) => ['commercial', 'route_changed', 'driver_resigned'].includes(r.kind));
  const lastPromise = [...rs].reverse().find((r) => r.kind === 'coming' || r.kind === 'coming_tomorrow');
  const lastR = rs[rs.length - 1];
  const missed = Math.max(0, p.missed);
  let fu = 0, fuWhy = '', kind = '';
  if (missed < 2) { fuWhy = missed === 0 ? 'not missing, nothing to follow up' : 'skipped one trip, normal'; kind = missed === 0 ? 'not_missing' : 'skipped_one'; }
  else if (commercial) { fu = 20; fuWhy = commercial.kind.replace('_', ' '); kind = commercial.kind; }
  else if (notReach >= 3) { fu = 15; fuWhy = `not reachable ${notReach} times`; kind = 'driver_unreachable'; }
  else if (!rs.length) { fu = 20; fuWhy = 'nobody asked'; kind = 'nobody_asked'; }
  else if (lastPromise && lastPromise === lastR) { fu = 20; fuWhy = 'said coming, did not come'; kind = 'broken_promise'; }
  else if (diffDays(lastR.day, D) > 7) { fu = 10; fuWhy = 'last reason over a week old'; kind = 'stale_reason'; }
  else { fuWhy = 'fresh reason on record'; kind = 'reason_recorded'; }
  const pts = {
    regularity: Math.round(Math.min(p.visits28 / 14, 1) * 30),
    loss: missed >= 4 ? 30 : missed === 3 ? 22 : missed === 2 ? 15 : missed === 1 ? 8 : 0,
    followup: fu,
    freshness: missed === 0 ? 0 : p.daysGone <= 7 ? 10 : 5,
    slot: SLOT[p.tier],
    operator: opWeight(p.op),
  };
  // Slot is a MULTIPLIER, not an added part: urgency (out of 100) x slot factor (slot sales per bus / best slot's).
  // So a late-night bus can't climb above peak buses however bad its other parts are.
  const urgency = pts.regularity + pts.loss + pts.followup + pts.freshness + pts.operator; // max 100
  const factor = pts.slot / 10;
  const score = Math.round(urgency * factor);
  const calc = `Priority: regularity ${pts.regularity} (${p.visits28} visits in 28d / 14 x 30) + loss ${pts.loss} (missed ${missed} due trip${missed === 1 ? '' : 's'}) + follow-up ${pts.followup} (${fuWhy}) + freshness ${pts.freshness} (${missed === 0 ? 'not stopped' : `last seen ${p.daysGone}d ago`})` +
    ` + operator ${pts.operator} (${opLabel(p.op)}) = ${urgency} / 100` +
    ` | x slot factor ${factor.toFixed(2)} (${p.tier}, ${fmt(p.usualMin)}${slotWhy(p.tier)}) = ${score}`;
  const baseWhy = missed === 0 ? (k >= p.cycle ? `Due tonight (every ${p.cycle}d, last ${k}d ago)` : `Not due yet (every ${p.cycle}d, last ${k}d ago)`)
    : missed === 1 ? `Skipped 1 due trip (every ${p.cycle}d, last ${k}d ago)`
    : `${fuWhy[0].toUpperCase() + fuWhy.slice(1)}; missed ${missed} due trips, last seen ${p.lastSeen}`;
  const opBlocked = blocked.has(p.op);
  const why = opBlocked ? `${NOT_ALLOWED_WHY}. ${baseWhy}` : baseWhy;
  rows.push({ ...base, call: 'Driver call', kind, pts, score, calc, why, opBlocked });
}

const drivers = rows.filter((r) => r.call === 'Driver call').sort((a, b) => b.score - a.score || b.v28 - a.v28 || a.bus.localeCompare(b.bus));
const opBuses = rows.filter((r) => r.call === 'Operator call');
const left = rows.filter((r) => r.out);
const operators = opItems.map((i) => ({ ...i, opName: opName(i.op), covered: opBuses.filter((r) => r.op === i.op).map((r) => r.bus) }));
const counts = {
  start: rows.length, fz: fz.size, model: e.buses.length,
  left: { arrived: left.filter((r) => r.out === 'arrived').length, snoozed: left.filter((r) => r.out === 'snoozed').length, new: left.filter((r) => r.out === 'new').length },
  opCalls: operators.length, opBuses: opBuses.length, drivers: drivers.length, covered: drivers.length + opBuses.length,
  opBlockedBuses: drivers.filter((r) => r.opBlocked).length, droppedOpCalls: droppedOps.length,
  fzCovered: [...fz.keys()].filter((b) => rows.find((r) => r.bus === b && !r.out)).length,
};
fs.writeFileSync(path.join(OUT, `calllist-${D}.json`), JSON.stringify({ day: D, counts, drivers, opBuses, left, operators, droppedOps, slotWeights: SW }));

// ---- SQL for public.t44_call_list (re-runnable: replaces that day's rows)
const q = (s: any) => (s == null ? 'null' : `'${String(s).replace(/'/g, "''")}'`);
const arr = (xs: string[]) => (xs.length ? `array[${xs.map(q).join(',')}]::text[]` : 'null');
const OPKIND: Record<string, string> = { lost_operator: 'Lost operator', losing_fleet: 'Losing fleet', peak_shift: 'Peak shift', big_operator_declining: 'Big operator declining' };
let rank = 0;
const values = [
  ...operators.map((o) => [q(D), ++rank, q('operator_call'), q(OPKIND[o.kind] || o.kind), 'null', arr(o.covered), q(o.opName), o.score, q(o.calc), q(o.why),
    o.covered.some((b) => fz.has(b)) ? 'true' : 'false']),
  ...drivers.map((b) => [q(D), ++rank, q('driver_call'), q(b.opBlocked ? 'Operator fleet loss (driver call)' : b.missed >= 2 ? `Missed ${b.missed} trips` : b.missed === 1 ? 'Skipped 1 trip' : 'Not missing'), q(b.bus), 'null',
    q(b.opName), b.score, q(b.calc), q(b.why), b.fz ? 'true' : 'false']),
].map((v) => `  (${v.join(', ')})`);
const sql = `-- T44 call list for ${D}: ${operators.length} operator calls + ${drivers.length} driver calls
begin;
delete from public.t44_call_list where target_day = ${q(D)};
insert into public.t44_call_list
  (target_day, rank, call_type, category, bus_no, buses, operator_name, score, score_calc, why, in_fleetzen)
values
${values.join(',\n')};
commit;
`;
fs.writeFileSync(path.join(OUT, `calllist-${D}.sql`), sql);
console.log(`calllist-${D}: ${operators.length} operator calls (${opBuses.length} buses) + ${drivers.length} driver calls; left out ${left.length}; FleetZen ${counts.fzCovered}/${counts.fz} on our list`);
if (droppedOps.length) console.log(`Not callable, so no operator call: ${droppedOps.map((o) => `${o.opName} (${o.kind})`).join(', ')}; ${counts.opBlockedBuses} of their buses moved to driver calls`);
console.log(`SQL: out/calllist-${D}.sql`);
