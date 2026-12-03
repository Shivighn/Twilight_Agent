// v5: no chance cut-off. Start = FleetZen's list + every bus our model tracks (seen in last 14 days).
// Leave out: arrived last night (holidays skipped), snoozed by a reason, new in first 5 days.
// Operator losing most of its fleet (or lost) -> its buses go under the operator call.
// The rest -> driver call, scored with the original 6 parts: priority (regularity, loss, follow-up, freshness) + slot + operator weight.
import * as fs from 'fs';
import * as path from 'path';
const ROOT = process.argv[2], OUT = process.argv[3];
const { buildPriority } = require(path.join(ROOT, 'src/2-agent'));
const { addDays, diffDays, normalGap, BIG_OPERATORS } = require(path.join(ROOT, 'src/common'));
const D = '2026-12-03';
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'out/dataset.json'), 'utf8'));
const e = JSON.parse(fs.readFileSync(path.join(ROOT, `out/expectancy-${D}.json`), 'utf8'));
const set = buildPriority(data, D);
const P = set.profiles;
const opName = (c: string) => data.operators[c] || c;
const fmt = (m: number) => { const h = (Math.floor(m / 60) + 4) % 24, mm = Math.round(m % 60); return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const chance = new Map<string, any>(e.buses.map((b: any) => [b.bus, b]));

// FleetZen list
const check = [addDays(D, -2), addDays(D, -4), addDays(D, -6)];
const fz = new Map<string, string>();
for (const v of data.visits) if (check.includes(v.day) && (!fz.has(v.bus) || v.day > fz.get(v.bus)!)) fz.set(v.bus, v.day);
const fzLabel = (b: string) => (!fz.has(b) ? null : fz.get(b) === check[0] ? 'Arrived 2d ago' : `Missed (last ${fz.get(b)!.slice(8)}-${fz.get(b)!.slice(5, 7)})`);

const start = new Set<string>([...fz.keys(), ...e.buses.map((b: any) => b.bus)]);
const opItems = set.items.filter((i: any) => i.action === 'Operator call');
const rolled = new Map<string, any>(); // op -> losing_fleet / lost_operator item
for (const i of opItems) if (i.kind === 'losing_fleet' || i.kind === 'lost_operator') rolled.set(i.op, i);

const regularsOf = new Map<string, number>();
for (const p of Object.values<any>(P)) if (p.category === 'regular') regularsOf.set(p.op, (regularsOf.get(p.op) || 0) + 1);
const opWeight = (op: string) => (BIG_OPERATORS.has(op) ? 2 : (regularsOf.get(op) || 0) >= 10 ? 5 : 10);
const opLabel = (op: string) => (BIG_OPERATORS.has(op) ? 'big operator' : `${(regularsOf.get(op) || 0) >= 10 ? 'mid' : 'small'} operator, ${regularsOf.get(op) || 0} regular buses`);
const SLOT: Record<string, number> = { Peak: 10, Normal: 6, Early: 6, Late: 3 };

const rows: any[] = [];
for (const bus of start) {
  const p = P[bus]; if (!p) continue;
  const m = chance.get(bus);
  const k = normalGap(p.lastSeen, D);
  const base = { bus, op: p.op, opName: opName(p.op), fz: fzLabel(bus), chance: m ? Math.round(m.chance * 100) : null, ccalc: m ? m.calc : null,
    time: fmt(p.usualMin), tier: p.tier, k, daysGone: p.daysGone, cycle: p.cycle, missed: Math.max(0, p.missed), v28: p.visits28, firstSeen: p.firstSeen, lastSeen: p.lastSeen };
  // ---- leave-outs
  if (k <= 1) { rows.push({ ...base, out: 'arrived', outWhy: p.daysGone <= 1 ? `Arrived last night (${p.lastSeen.slice(8)}-${p.lastSeen.slice(5, 7)})` : `Last came ${p.lastSeen}; only holiday nights missed since` }); continue; }
  if (p.snoozedUntil) { rows.push({ ...base, out: 'snoozed', outWhy: `Snoozed till ${p.snoozedUntil}: ${p.snoozeWhy}` }); continue; }
  if (diffDays(p.firstSeen, D) <= 5) { rows.push({ ...base, out: 'new', outWhy: `New bus, first seen ${p.firstSeen} (${diffDays(p.firstSeen, D)} days ago)` }); continue; }
  // ---- operator call (losing fleet / lost operator)
  if (rolled.has(p.op)) { const it = rolled.get(p.op); rows.push({ ...base, call: 'Operator call', opKind: it.kind, score: it.score, calc: it.calc }); continue; }
  // ---- driver call: original 6 parts
  const rs = p.reasonsSince as any[];
  const notReach = rs.filter((r) => r.kind === 'not_reachable').length;
  const commercial = rs.find((r) => ['commercial', 'route_changed', 'driver_resigned'].includes(r.kind));
  const lastPromise = [...rs].reverse().find((r) => r.kind === 'coming' || r.kind === 'coming_tomorrow');
  const lastR = rs[rs.length - 1];
  const missed = Math.max(0, p.missed);
  let fu = 0, fuWhy = '', kind = '';
  if (missed < 2) { fuWhy = missed === 0 ? 'not missing, nothing to follow up' : 'skipped one trip, normal'; kind = missed === 0 ? 'due_or_not_yet' : 'skipped_one'; }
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
  const raw = Object.values(pts).reduce((a, b) => a + b, 0);
  const score = Math.round((raw / 110) * 100);
  const calc = `Priority: regularity ${pts.regularity} (${p.visits28} visits in 28d / 14 x 30) + loss ${pts.loss} (missed ${missed} due trip${missed === 1 ? '' : 's'}) + follow-up ${pts.followup} (${fuWhy}) + freshness ${pts.freshness} (${missed === 0 ? 'not stopped' : `last seen ${p.daysGone}d ago`})` +
    ` | Slot ${pts.slot} (${p.tier}, ${fmt(p.usualMin)}) | Operator ${pts.operator} (${opLabel(p.op)}) = ${raw} / 110 x 100 = ${score}`;
  const why = missed === 0 ? (k >= p.cycle ? `Due tonight (every ${p.cycle}d, last ${k}d ago)` : `Not due yet (every ${p.cycle}d, last ${k}d ago)`)
    : missed === 1 ? `Skipped 1 due trip (every ${p.cycle}d, last ${k}d ago)`
    : `${fuWhy[0].toUpperCase() + fuWhy.slice(1)}; missed ${missed} due trips, last seen ${p.lastSeen}`;
  rows.push({ ...base, call: 'Driver call', kind, pts, score, calc, why });
}
const drivers = rows.filter((r) => r.call === 'Driver call').sort((a, b) => b.score - a.score || b.v28 - a.v28);
const opBuses = rows.filter((r) => r.call === 'Operator call');
const left = rows.filter((r) => r.out);
const operators = opItems.map((i: any) => ({ ...i, opName: opName(i.op), covered: opBuses.filter((r) => r.op === i.op).map((r) => r.bus) }));
const counts = {
  start: rows.length, fz: fz.size, model: e.buses.length,
  left: { arrived: left.filter((r) => r.out === 'arrived').length, snoozed: left.filter((r) => r.out === 'snoozed').length, new: left.filter((r) => r.out === 'new').length },
  opCalls: operators.length, opBuses: opBuses.length, drivers: drivers.length, covered: drivers.length + opBuses.length,
  fzCovered: [...fz.keys()].filter((b) => rows.find((r) => r.bus === b && !r.out)).length,
};
fs.writeFileSync(OUT, JSON.stringify({ day: D, counts, drivers, opBuses, left, operators }));
console.log(JSON.stringify(counts));
const band: Record<string, number> = {}; for (const r of drivers) { const b = r.missed >= 2 ? 'missed2+' : r.missed === 1 ? 'missed1' : 'missed0'; band[b] = (band[b] || 0) + 1; }
console.log(band, 'top', drivers.slice(0, 5).map((r) => `${r.bus} ${r.score}`).join(', '), '| bottom', drivers.slice(-2).map((r) => `${r.bus} ${r.score}`).join(', '));
console.log('FZ left out:', left.filter((r) => r.fz).map((r) => r.out).reduce((a: any, x: string) => ((a[x] = (a[x] || 0) + 1), a), {}));
