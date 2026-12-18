/*
 * Occupancy history from the WhatsApp CSVs ("occupancy older data redbus/"), for days the
 * T44 table doesn't have (it starts 10 Dec). Same parsing as the daily job
 * (src/todayOccupancy/store.js) and scripts/occupancy-backfill.js: each CSV's own
 * Jadcherla column gives its date; two files for one day -> the one with more buses.
 * Writes occ_csv.json: rows in the same shape as occ_data.json's `occ`.
 */
const fs = require('fs');
const path = require('path');
const REPO = path.join(__dirname, '..', '..', '..', '..', '..');
const DIR = path.join(REPO, 'occupancy older data redbus');
const { buildRows } = require(path.join(REPO, 'src', 'todayOccupancy', 'store.js'));

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

// report date = most common evening (12:00+) Jadcherla day; year: latest one not after the newest file
function reportDateOf(headers, data) {
  const ji = headers.indexOf('Jadcherla');
  const count = new Map();
  for (const v of data) {
    const m = /^(\d{1,2})-([A-Za-z]{3})\s+(\d{1,2}):/.exec(String(v[ji] || '').trim());
    if (!m || !MONTHS[m[2].toLowerCase()] || Number(m[3]) < 12) continue;
    const k = `${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
    count.set(k, (count.get(k) || 0) + 1);
  }
  if (!count.size) return null;
  const md = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return Number(md.slice(0, 2)) >= 9 ? `2026-${md}` : `2027-${md}`;
}

const byDay = new Map();
for (const name of fs.readdirSync(DIR).filter((n) => /\.csv$/i.test(n))) {
  const csv = parseCsv(fs.readFileSync(path.join(DIR, name), 'utf8'));
  const headers = (csv[0] || []).map((h) => String(h).trim());
  if (!headers.includes('Bus Number') || !headers.includes('Seats sold')) continue;
  const day = reportDateOf(headers, csv.slice(1));
  if (!day) continue;
  const { rows } = buildRows(csv, day);
  if (rows.length && (!byDay.has(day) || rows.length > byDay.get(day).length)) byDay.set(day, rows);
}
const out = [];
for (const [day, rows] of [...byDay.entries()].sort()) {
  for (const r of rows) {
    const t = /T(\d{2}:\d{2})/.exec(r.jadcherla_at || '');
    out.push({
      day, bus: String(r.bus_number).toUpperCase().replace(/\s+/g, ''), operator: r.operator, route: r.route,
      jad: t ? t[1] : null, est: r.jadcherla_estimated, seats_sold: r.seats_sold, total_seats: r.total_seats, asp: r.asp,
    });
  }
}
fs.writeFileSync(path.join(__dirname, 'occ_csv.json'), JSON.stringify(out));
console.log(`occ_csv.json: ${out.length} bus rows, ${byDay.size} days ${[...byDay.keys()].sort()[0]}..${[...byDay.keys()].sort().pop()}`);
