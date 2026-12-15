// Facts for the 11 Dec page: reasons ignored because the bus came that same day, and why chances moved.
// Usage (from BusExpectancyAgent/): npx ts-node --transpile-only docs/artifacts/build/facts_11.ts <old src/2-agent.ts>
import * as fs from 'fs';
import { buildPriority, classifyReason } from '../../../src/2-agent';
import { addDays } from '../../../src/common';
const D = '2026-12-11';
const data = JSON.parse(fs.readFileSync('out/dataset.json', 'utf8'));
const old = require(process.argv[2]);
const came = new Set(data.visits.map((v: any) => v.bus + '|' + v.day));
const opName = (c: string) => data.operators[c] || c;
const opOf = new Map<string, string>(data.visits.map((v: any) => [v.bus, v.op]));
const K = (r: any) => classifyReason(r.code, r.note).kind;
// All reasons before D, and how many are now ignored (bus came that same day), by kind.
const kinds: Record<string, { n: number; ignored: number }> = {};
for (const r of data.reasons) { if (r.day >= D) continue; const x = kinds[K(r)] ??= { n: 0, ignored: 0 }; x.n++; if (came.has(r.bus + '|' + r.day)) x.ignored++; }
// Feedback 1 proof: reasons for last night where the bus came anyway.
const sameDay = data.reasons.filter((r: any) => r.day === addDays(D, -1) && came.has(r.bus + '|' + r.day))
  .map((r: any) => ({ bus: r.bus, op: opName(opOf.get(r.bus) || ''), kind: K(r), note: r.note }))
  .filter((r: any) => !['coming', 'not_reachable'].includes(r.kind));
// Cause per bus for big chance moves: cycle changed because an ignored weekly note.
const pn = buildPriority(data, D).profiles, po = old.buildPriority(data, D).profiles;
const causes: Record<string, string> = {};
for (const bus of Object.keys(pn)) {
  if (!po[bus] || po[bus].cycle === pn[bus].cycle) continue;
  const w = data.reasons.find((r: any) => r.bus === bus && K(r) === 'weekly' && came.has(r.bus + '|' + r.day));
  causes[bus] = w ? `Note "${String(w.note).trim()}" (${w.day}) was given on a night the bus came; now ignored, so its rhythm is read from visits: every ${po[bus].cycle} → every ${pn[bus].cycle} days`
    : `Rhythm every ${po[bus].cycle} → every ${pn[bus].cycle} days`;
}
fs.writeFileSync('docs/artifacts/build/facts_11.json', JSON.stringify({ kinds, sameDay, causes }, null, 1));
console.log({ kinds, sameDay: sameDay.length, causes });
