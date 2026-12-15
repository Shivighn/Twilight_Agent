// Builds the 11 Dec 2026 page: what ignoring same-day-arrival reasons adds/removes, the new score logic, and today's list.
// Usage (from BusExpectancyAgent/): node docs/artifacts/build/make_11.js
// Needs out/calllist-2026-12-11.json, out/expectancy-2026-12-11.json (new logic),
// build/base_11/old_*.json (same day, logic before this change) and build/facts_11.json (facts_11.ts).
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..', '..'), B = __dirname, D = '2026-12-11';
const J = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const nc = J(path.join(ROOT, 'out', `calllist-${D}.json`)), ne = J(path.join(ROOT, 'out', `expectancy-${D}.json`));
const oc = J(path.join(B, 'base_11', 'old_calllist.json')), oe = J(path.join(B, 'base_11', 'old_expectancy.json'));
const facts = J(path.join(B, 'facts_11.json'));
const pct = (x) => (x == null ? null : Math.round(x * 100));

// ---- membership diff (call list), old vs new
const status = (c) => {
  const m = new Map();
  for (const r of c.drivers) m.set(r.bus, { s: 'Driver call', r });
  for (const r of c.opBuses) m.set(r.bus, { s: 'Operator call', r });
  for (const r of c.left) m.set(r.bus, { s: 'Left out', r });
  return m;
};
const so = status(oc), sn = status(nc);
const oChance = new Map(oe.buses.map((b) => [b.bus, b])), nChance = new Map(ne.buses.map((b) => [b.bus, b]));
const on = (x) => x && x.s !== 'Left out';
const added = [], removed = [];
for (const bus of new Set([...so.keys(), ...sn.keys()])) {
  const a = so.get(bus), b = sn.get(bus);
  const row = (x, y) => ({
    bus, op: (y || x).r.opName, time: (y || x).r.time, tier: (y || x).r.tier,
    before: x ? (x.s === 'Left out' ? x.r.outWhy : `${x.s}, score ${x.r.score}`) : 'Not tracked',
    after: y ? (y.s === 'Left out' ? y.r.outWhy : `${y.s}, score ${y.r.score}`) : 'Not tracked',
    score: y && y.s !== 'Left out' ? y.r.score : null, why: y ? y.r.why || y.r.outWhy : '',
    c0: pct(oChance.get(bus)?.chance), c1: pct(nChance.get(bus)?.chance),
    w0: oChance.get(bus)?.why || '', w1: nChance.get(bus)?.why || '',
  });
  if (!on(a) && on(b)) added.push(row(a, b));
  else if (on(a) && !on(b)) removed.push(row(a, b));
}
added.sort((x, y) => y.score - x.score || x.bus.localeCompare(y.bus));
// Score changes for buses on both lists
const scoreCh = [...sn].filter(([bus, y]) => on(y) && on(so.get(bus)) && so.get(bus).r.score !== y.r.score)
  .map(([bus, y]) => ({ bus, op: y.r.opName, s0: so.get(bus).r.score, s1: y.r.score, why: y.r.why, cause: facts.causes[bus] || '' }));
// Expectancy: buses expected more / less tonight (5+ points), more first
const chg = ne.buses.filter((b) => oChance.has(b.bus)).map((b) => {
  const o = oChance.get(b.bus);
  return { bus: b.bus, op: nc.drivers.concat(nc.opBuses, nc.left).find((r) => r.bus === b.bus)?.opName || b.op,
    c0: pct(o.chance), c1: pct(b.chance), w0: o.why, w1: b.why, time: b.usualMin, cause: facts.causes[b.bus] || '' };
});
const causeOps = new Set(chg.filter((x) => x.cause).map((x) => x.op));
for (const x of chg) if (!x.cause && causeOps.has(x.op) && x.w0 === x.w1)
  x.cause = `Same rhythm as before, but other ${x.op} buses are no longer treated as weekly, so the ${x.op} rate it is compared with changed`;
const up = chg.filter((x) => x.c1 - x.c0 >= 5).sort((a, b) => (b.c1 - b.c0) - (a.c1 - a.c0));
const down = chg.filter((x) => x.c0 - x.c1 >= 5).sort((a, b) => (a.c1 - a.c0) - (b.c1 - b.c0));
const small = chg.filter((x) => x.c0 !== x.c1).length - up.length - down.length;

// ---- today's list (new logic)
const fzOf = (r) => (r.fz ? r.fz : '');
const ops = nc.operators.map((o) => ({ op: o.opName, kind: o.kind, score: o.score, why: o.why, calc: o.calc, buses: o.covered }));
const drivers = nc.drivers.map((r) => ({ bus: r.bus, op: r.opName, score: r.score, kind: r.kind, why: r.why, calc: r.calc, ch: r.chance, time: r.time, tier: r.tier, fz: fzOf(r) }));
const left = nc.left.map((r) => ({ bus: r.bus, op: r.opName, out: r.out, why: r.outWhy }));
const exp = { total: +ne.total.toFixed(1), low: Math.round(ne.low), high: Math.round(ne.high), peak: +ne.peak.toFixed(1), oldTotal: +oe.total.toFixed(1), bySlot: ne.bySlot.map((x) => +x.toFixed(1)), buses: ne.buses.length, missed: ne.likelyMissed.length };
const DATA = { D, added, removed, scoreCh, up, down, small, ops, drivers, left, exp, counts: nc.counts, oldCounts: oc.counts, facts };

const tpl = fs.readFileSync(path.join(B, 'v11_template.html'), 'utf8');
const html = tpl.replace('/*__DATA__*/null', JSON.stringify(DATA).replace(/</g, '\\u003c'));
const outName = `t44-call-list-${D}.html`;
fs.writeFileSync(path.join(B, outName), html);
fs.writeFileSync(path.join(B, '..', outName), html);
console.log(`${outName}: list +${added.length} -${removed.length}, scores changed ${scoreCh.length}, expected more ${up.length}, less ${down.length} (+${small} of 1-4 pts), ${ops.length} operator + ${drivers.length} driver calls, ${(html.length / 1024).toFixed(0)} KB`);
