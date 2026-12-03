/*
 * Terminal 44 expectancy prototype â€” runs the whole flow and writes a readable report.
 *
 *   dataset (1-dataset.ts) -> agent (2-agent.ts) -> priority set -> expectancy (3-expectancy.ts)
 *
 * Read-only: it uses out/dataset.json (run 1-dataset.ts first) and writes only to out/.
 *
 * Usage (from twilight-fleetzen-backend/):
 *   npx ts-node --transpile-only scripts/t44-expectancy/run.ts [YYYY-MM-DD] [--backtest FROM TO]
 *   default day = the day after the dataset ends (tonight); default backtest = 2 Nov to the dataset's last day.
 * Output: out/report-<day>.md
 */
import * as fs from 'fs';
import * as path from 'path';
import { addDays, Dataset, dayRange, fmtDay, fmtTime, HOLIDAYS, SLOTS, slotOf } from './common';
import { buildPriority, PrioritySet } from './2-agent';
import { actualOf, buildExpectancy, Expectancy } from './3-expectancy';

const OUT = path.join(__dirname, '..', 'out');
const data: Dataset = JSON.parse(fs.readFileSync(path.join(OUT, 'dataset.json'), 'utf8'));
const args = process.argv.slice(2);
const D = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a) && args.indexOf(a) === 0) ?? addDays(data.to, 1);
const bi = args.indexOf('--backtest');
const btFrom = bi >= 0 ? args[bi + 1] : '2026-11-02';
const btTo = bi >= 0 ? args[bi + 2] : data.to;

const name = (op: string) => data.operators[op] ?? op;
const r1 = (x: number) => x.toFixed(1);
const r0 = (x: number) => String(Math.round(x));
const pct = (x: number) => Math.round(x * 100) + '%';
const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

// ---------- tonight ----------
const pri: PrioritySet = buildPriority(data, D);
const exp: Expectancy = buildExpectancy(data, pri, D);
const L: string[] = [];
L.push(`# Terminal 44: priority set and expectancy for ${fmtDay(D)} ${D.slice(0, 4)}`);
L.push(`\nBuilt from ${data.visits.length} bus visits and ${data.reasons.length} recorded reasons, ${fmtDay(data.from)} to ${fmtDay(data.to)}. Only data before ${fmtDay(D)} is used. Diwali (7-9 Nov) is left out of every rate.`);

L.push(`\n## 1. Priority set (agent output)\n`);
const groups: [string, string][] = [
  ['Operator call', 'Operator-level: talk to the operator, not each driver'],
  ['Call driver', 'Regular bus missing 2+ due-days, or moved out of its usual slot'],
];
L.push(table(['Action', 'Items'], groups.map(([g]) => [g, pri.items.filter((i) => i.action === g).length])));
L.push(`\nAlso: ${pri.lostBuses.length} regular buses lost 15-42 days ago (win-back list below), ${pri.counts.snoozed} snoozed by a reason, ${pri.counts.skippedOne} regulars that skipped just one trip (normal, not listed), ${pri.counts.newBuses} new buses (first seen in the last 14 days), ${pri.counts.oneOff} one-off buses (1-2 visits, a count only).`);
if (pri.dataGaps.length)
  L.push(`\n**Data gap:** reasons were barely recorded on ${pri.dataGaps.map((g) => `${fmtDay(g.day)} (${g.reasons})`).join(', ')}. Buses that stopped around then may show "nobody asked" when the team did ask.`);
for (const [g, sub] of groups) {
  const its = pri.items.filter((i) => i.action === g);
  if (!its.length) continue;
  L.push(`\n### ${g}: ${sub}\n`);
  L.push(table(['#', 'Score', 'Operator', 'Bus', 'Why'], its.map((i, n) => [n + 1, i.score, name(i.op), i.bus ?? (i.buses?.length ? `${i.buses.length} buses` : ''), i.why.replace(/\|/g, '/')])));
}
if (pri.snoozed.length) {
  L.push(`\n### Snoozed (not called today)\n`);
  L.push(table(['Bus', 'Operator', 'Until', 'Why'], pri.snoozed.map((s) => [s.bus, name(s.op), fmtDay(s.until), s.why])));
}
if (pri.lostBuses.length) {
  L.push(`\n### Lost regular buses, 15-42 days (win-back, peak buses first)\n`);
  L.push(table(['Bus', 'Operator', 'Last seen', 'Visit-days (42 d)', 'Usual slot'], pri.lostBuses.map((b) => [b.bus, name(b.op), fmtDay(b.lastSeen), b.visits42, b.tier])));
}

L.push(`\n## 2. Expectancy tonight\n`);
L.push(table(['', 'Expected', 'Range'], [
  ['All buses', r1(exp.total), `${r0(exp.low)}-${r0(exp.high)}`],
  ['Peak, 8-10 PM', r1(exp.peak), `${r0(exp.peakLow)}-${r0(exp.peakHigh)}`],
  ['Known buses (listed)', r1(exp.fromKnown), ''],
  ['New buses (count only)', r1(exp.fromNew), ''],
]));
L.push(`\n**By slot**\n`);
L.push(table(SLOTS.map(String), [exp.bySlot.map(r1)]));
L.push(`\n**By operator** (top 15)\n`);
L.push(table(['Operator', 'Expected', 'Known buses', 'New', 'Likely missed'], exp.byOp.slice(0, 15).map((o) => [name(o.op), r1(o.expected), r1(o.known), r1(o.newBuses), o.likelyMissed])));
L.push(`\n**Likely missed tonight** (due by its own rhythm, chance under 40%; peak buses first)\n`);
L.push(table(['Bus', 'Operator', 'Usual time', 'Chance', 'Confidence', 'Why', 'Agent action'],
  exp.likelyMissed.map((b) => [b.bus, name(b.op), fmtTime(b.usualMin), pct(b.chance), b.confidence, b.why, b.action ? `${b.action} (${b.actionKind?.replace('_', ' ')})` : '-'])));
L.push(`\n<details><summary>Every known bus, by usual time (${exp.buses.length})</summary>\n`);
L.push(table(['Bus', 'Operator', 'Usual time', 'Slot', 'Chance', 'Confidence', 'Why'],
  exp.buses.map((b) => [b.bus, name(b.op), fmtTime(b.usualMin), SLOTS[b.slot], pct(b.chance), b.confidence, b.why])));
L.push(`\n</details>`);

// ---------- backtest ----------
const days = dayRange(btFrom, btTo).filter((d) => !HOLIDAYS.has(d));
const rows: { d: string; pred: number; act: number; base: number; peakP: number; peakA: number; slotErr: number; baseSlotErr: number; missed: number; missedRight: number }[] = [];
const calib = [...Array(10)].map(() => ({ n: 0, came: 0 }));
for (const d of days) {
  const p = buildPriority(data, d), e = buildExpectancy(data, p, d), a = actualOf(data, d);
  // Today's rule: every bus that came two days earlier is expected.
  const base = data.visits.filter((v) => v.day === addDays(d, -2));
  const baseSlots = [0, 0, 0, 0, 0, 0];
  for (const v of base) baseSlots[slotOf(v.min)]++;
  for (const b of e.buses) { const c = calib[Math.min(9, Math.floor(b.chance * 10))]; c.n++; if (a.buses.has(b.bus)) c.came++; }
  rows.push({
    d, pred: e.total, act: a.total, base: base.length, peakP: e.peak, peakA: a.peak,
    slotErr: e.bySlot.reduce((s, x, i) => s + Math.abs(x - a.bySlot[i]), 0) / 6,
    baseSlotErr: baseSlots.reduce((s, x, i) => s + Math.abs(x - a.bySlot[i]), 0) / 6,
    missed: e.likelyMissed.length, missedRight: e.likelyMissed.filter((b) => !a.buses.has(b.bus)).length,
  });
}
const mean = (f: (r: (typeof rows)[0]) => number) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
L.push(`\n## 3. Backtest: ${fmtDay(btFrom)} to ${fmtDay(btTo)} (${rows.length} days, Diwali left out)\n`);
L.push(`Each day predicted using only the days before it.\n`);
L.push(table(['Measure', "Today's rule (came 2 days ago)", 'This model'], [
  ['Error in daily total (average)', r1(mean((r) => Math.abs(r.base - r.act))), r1(mean((r) => Math.abs(r.pred - r.act)))],
  ['Bias (predicted minus actual)', r1(mean((r) => r.base - r.act)), r1(mean((r) => r.pred - r.act))],
  ['Error per slot (average)', r1(mean((r) => r.baseSlotErr)), r1(mean((r) => r.slotErr))],
  ['Error in peak 8-10 PM (average)', '-', r1(mean((r) => Math.abs(r.peakP - r.peakA)))],
  ['"Likely missed" that really did not come', '-', pct(rows.reduce((s, r) => s + r.missedRight, 0) / Math.max(1, rows.reduce((s, r) => s + r.missed, 0)))],
]));
L.push(`\n**Calibration** (buses given this chance: how many came)\n`);
L.push(table(['Chance', ...calib.map((_, i) => `${i * 10}-${i * 10 + 10}%`)], [['Came', ...calib.map((c) => (c.n ? pct(c.came / c.n) : '-'))], ['Buses', ...calib.map((c) => c.n)]]));
L.push(`\n<details><summary>Day by day</summary>\n`);
L.push(table(['Day', 'Actual', "Today's rule", 'Model', 'Peak actual', 'Peak model', 'Likely missed (right)'],
  rows.map((r) => [fmtDay(r.d), r.act, r.base, r1(r.pred), r.peakA, r1(r.peakP), `${r.missed} (${r.missedRight})`])));
L.push(`\n</details>`);

fs.writeFileSync(path.join(OUT, `report-${D}.md`), L.join('\n') + '\n');
fs.writeFileSync(path.join(OUT, `priority-${D}.json`), JSON.stringify({ ...pri, profiles: undefined }, null, 1));
fs.writeFileSync(path.join(OUT, `expectancy-${D}.json`), JSON.stringify(exp, null, 1));
fs.writeFileSync(path.join(OUT, `backtest-${D}.json`), JSON.stringify({ rows, calib }, null, 1));
console.log(`report-${D}.md written. Tonight: ${r1(exp.total)} buses (${r0(exp.low)}-${r0(exp.high)}), peak ${r1(exp.peak)}, likely missed ${exp.likelyMissed.length}.`);
console.log(`Backtest ${rows.length} days: total error ${r1(mean((r) => Math.abs(r.pred - r.act)))} vs today's rule ${r1(mean((r) => Math.abs(r.base - r.act)))}; slot error ${r1(mean((r) => r.slotErr))} vs ${r1(mean((r) => r.baseSlotErr))}; peak error ${r1(mean((r) => Math.abs(r.peakP - r.peakA)))}.`);

