const path = require('path');
const dir = process.argv[2], outFile = process.argv[3];
const D = process.argv[4] || '2026-12-03';
const d = require(path.join(dir, 'out/dataset.json'));
const e = require(path.join(dir, `out/expectancy-${D}.json`));
const p = require(path.join(dir, `out/priority-${D}.json`));
const bt = require(path.join(dir, `out/backtest-${D}.json`));
const opName = (c) => d.operators[c] || c;
const fmt = (m) => { const h = (Math.floor(m / 60) + 4) % 24, mm = Math.round(m % 60); return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

// ---- input
const perDay = {}; for (const v of d.visits) perDay[v.day] = (perDay[v.day] || new Set()).add(v.bus);
const days = Object.keys(perDay).sort().map((k) => [k, perDay[k].size]);
const codes = {}; for (const r of d.reasons) codes[r.code] = (codes[r.code] || 0) + 1;
const input = {
  from: d.from, to: d.to, visits: d.visits.length, buses: new Set(d.visits.map((v) => v.bus)).size,
  operators: Object.keys(d.operators).length, reasons: d.reasons.length, days,
  codes: Object.entries(codes).sort((a, b) => b[1] - a[1]),
  sampleVisits: d.visits.slice(-4).map((v) => ({ ...v, opName: opName(v.op), time: fmt(v.min) })),
  sampleReasons: d.reasons.filter((r) => r.note).slice(-4),
  counts: p.counts,
};

// ---- model output + comparison with FleetZen's Daily Expectancy (missed-buses tab, default days=4):
// every bus seen on D-2, D-4 or D-6 (even days only), once, by its last of those days.
// Last = D-2 -> "Arrived 2d ago"; else -> "Missed" (since last + 2).
const addD = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
function fleetzenList(day) {
  const check = [addD(day, -2), addD(day, -4), addD(day, -6)];
  const last = new Map();
  for (const v of d.visits) if (check.includes(v.day) && (!last.has(v.bus) || v.day > last.get(v.bus))) last.set(v.bus, v.day);
  return last; // bus -> last check day
}
const fzMap = fleetzenList(D);
const ruleDay = addD(D, -2);
const ruleBuses = [...fzMap.keys()];
const fzGroup = (bus) => (fzMap.get(bus) === ruleDay ? 'Arrived 2d ago' : `Missed since ${addD(fzMap.get(bus), 2).slice(5)}`);
const fzArrived = ruleBuses.filter((b) => fzMap.get(b) === ruleDay).length;
// FleetZen's full list size on every backtest day (actuals: distinct buses that day)
const actualOn = (day) => new Set(d.visits.filter((v) => v.day === day).map((v) => v.bus));
for (const r of bt.rows) r.fz = fleetzenList(r.d).size;
const byBus = new Map(e.buses.map((b) => [b.bus, b]));
const lastVisit = new Map(); for (const v of d.visits) lastVisit.set(v.bus, v);
const visitsOf = new Map(); for (const v of d.visits) visitsOf.set(v.bus, (visitsOf.get(v.bus) || 0) + 1);
const row = (bus) => {
  const b = byBus.get(bus); const lv = lastVisit.get(bus);
  const fz = fzMap.has(bus) ? fzGroup(bus) : null;
  if (!b) return { bus, fz, op: opName(lv.op), chance: null, conf: '-', time: fmt(lv.min), why: visitsOf.get(bus) <= 2 ? `one-off bus (${visitsOf.get(bus)} visit${visitsOf.get(bus) > 1 ? 's' : ''} in 2 months)` : 'new bus, first seen in the last 14 days', calc: 'Not tracked bus by bus: too little history to have a rhythm. Counted only in the "new buses" number (7.8 tonight).' };
  return { bus, fz, op: opName(b.op), chance: Math.round(b.chance * 100), conf: b.confidence, time: fmt(b.usualMin), why: b.why, calc: b.calc, action: b.action || null };
};
const fleetzen = ruleBuses.map(row).sort((a, b) => (a.chance ?? -1) - (b.chance ?? -1));
const ours = e.buses.filter((b) => b.chance >= 0.5 && !ruleBuses.includes(b.bus)).map((b) => row(b.bus)).sort((a, b) => b.chance - a.chance);
const model = {
  total: e.total, low: e.low, high: e.high, peak: e.peak, peakLow: e.peakLow, peakHigh: e.peakHigh, fromKnown: e.fromKnown, fromNew: e.fromNew,
  bySlot: e.bySlot, byOp: e.byOp.slice(0, 10).map((o) => ({ ...o, name: opName(o.op) })),
  // Our list: the N most likely known buses, N = round(sum of their chances), plus the new-bus estimate.
  ourList: [...e.buses].sort((a, b) => b.chance - a.chance).slice(0, Math.round(e.fromKnown)).map((b) => row(b.bus)),
  knownCount: e.buses.length,
  knownSorted: [...e.buses].sort((a, b) => b.chance - a.chance).slice(0, Math.round(e.fromKnown) + 1).map((b) => ({ bus: b.bus, chance: Math.round(b.chance * 100) })),
  ruleDay, ruleCount: ruleBuses.length, fzArrived, fzMissed: ruleBuses.length - fzArrived, fleetzen, ours,
  likelyMissed: e.likelyMissed.map((b) => row(b.bus)),
  backtest: bt,
};

// ---- call list
const calls = p.items.map((i) => ({ ...i, opName: opName(i.op) }));
const lost = p.lostBuses.map((b) => ({ ...b, opName: opName(b.op) }));
const snoozed = p.snoozed.map((b) => ({ ...b, opName: opName(b.op) }));
require('fs').writeFileSync(outFile, JSON.stringify({ day: D, input, model, calls, lost, snoozed, dataGaps: p.dataGaps }));
console.log('rule buses', ruleBuses.length, '| fleetzen rows', fleetzen.length, '| missing from ours (<40%)', fleetzen.filter((r) => r.chance === null || r.chance < 40).length, '| ours not in fleetzen', ours.length, '| bytes', require('fs').statSync(outFile).size);
console.log('backtest keys', Object.keys(bt), JSON.stringify(bt).slice(0, 300));
