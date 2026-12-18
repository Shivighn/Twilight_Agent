/**
 * Backfill public.t44_todays_occupancy_dailyreport_data from old
 * todaysOccupancy_byBus*.csv files saved out of WhatsApp ("TERMINAL 44 Ops").
 *
 * Each CSV's own Jadcherla column ("16-Dec 21:20 (est)") tells which day it is,
 * so file names and download order don't matter. Rows are parsed and saved with
 * the same code the daily job uses (src/todayOccupancy/store.js).
 *
 *   node scripts/occupancy-backfill.js <folder>            dry run: lists what it found, writes nothing
 *   node scripts/occupancy-backfill.js <folder> --apply    saves days that are NOT already in the table
 *   node scripts/occupancy-backfill.js <folder> --apply --force   also replaces days already in the table
 *
 * <folder> is searched recursively for .csv files (a WhatsApp "Export chat" zip, unzipped, works).
 * Two files for the same day (a re-run): the one with more buses is used.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
require('dotenv').config({ path: [path.join(ROOT, '.env'), path.join(ROOT, 'BusExpectancyAgent', '.env')], quiet: true });
const { Client } = require('pg');
const { buildRows, saveDay } = require('../src/todayOccupancy/store');

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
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

function csvFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...csvFiles(p));
    else if (/\.csv$/i.test(e.name)) out.push(p);
  }
  return out;
}

/** Report date = the most common evening (12:00+) Jadcherla day; year = latest one not in the future. */
function reportDateOf(headers, data) {
  const ji = headers.indexOf('Jadcherla');
  if (ji === -1) return null;
  const count = new Map();
  for (const v of data) {
    const m = /^(\d{1,2})-([A-Za-z]{3})\s+(\d{1,2}):/.exec(String(v[ji] || '').trim());
    if (!m || !MONTHS[m[2].toLowerCase()] || Number(m[3]) < 12) continue;
    const k = `${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
    count.set(k, (count.get(k) || 0) + 1);
  }
  if (!count.size) return null;
  const md = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  let y = Number(today.slice(0, 4));
  if (`${y}-${md}` > today) y -= 1;
  return `${y}-${md}`;
}

async function daysInDb() {
  const { T44_DB_HOST, T44_DB_PORT, T44_DB_USER, T44_DB_PASSWORD, T44_DB_NAME } = process.env;
  if (!T44_DB_HOST) throw new Error('T44_DB_HOST not set (looked in .env and BusExpectancyAgent/.env)');
  const c = new Client({ host: T44_DB_HOST, port: Number(T44_DB_PORT || 5432), user: T44_DB_USER, password: T44_DB_PASSWORD, database: T44_DB_NAME, ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    const r = await c.query('select report_date::text d, count(*)::int n from public.t44_todays_occupancy_dailyreport_data group by 1');
    return new Map(r.rows.map((x) => [x.d, x.n]));
  } finally { await c.end().catch(() => {}); }
}

(async () => {
  const dir = process.argv[2];
  const apply = process.argv.includes('--apply'), force = process.argv.includes('--force');
  if (!dir || !fs.existsSync(dir)) { console.error('Usage: node scripts/occupancy-backfill.js <folder> [--apply] [--force]'); process.exit(1); }

  const byDay = new Map(); // date -> { file, rows, skipped }
  const ignored = [];
  for (const file of csvFiles(dir)) {
    const csv = parseCsv(fs.readFileSync(file, 'utf8'));
    const headers = (csv[0] || []).map((h) => String(h).trim());
    if (!headers.includes('Bus Number') || !headers.includes('Seats sold')) { ignored.push(`${path.basename(file)} (not a by-bus occupancy CSV)`); continue; }
    const date = reportDateOf(headers, csv.slice(1));
    if (!date) { ignored.push(`${path.basename(file)} (no Jadcherla dates)`); continue; }
    const { rows, skipped } = buildRows(csv, date);
    if (!rows.length) { ignored.push(`${path.basename(file)} (no usable rows)`); continue; }
    const prev = byDay.get(date);
    if (!prev || rows.length > prev.rows.length) byDay.set(date, { file, rows, skipped, dup: prev ? (prev.dup || 0) + 1 : 0 });
    else prev.dup = (prev.dup || 0) + 1;
  }

  const inDb = await daysInDb();
  const dates = [...byDay.keys()].sort();
  console.log('date        buses  occ%   asp   in DB  file');
  let toSave = [];
  for (const d of dates) {
    const { file, rows, skipped, dup } = byDay.get(d);
    const sold = rows.reduce((a, r) => a + r.seats_sold, 0), seats = rows.reduce((a, r) => a + r.total_seats, 0);
    const withAsp = rows.filter((r) => r.asp);
    const asp = withAsp.length ? Math.round(withAsp.reduce((a, r) => a + r.asp * r.seats_sold, 0) / Math.max(1, withAsp.reduce((a, r) => a + r.seats_sold, 0))) : '';
    const have = inDb.get(d);
    const save = !have || force;
    if (save) toSave.push(d);
    console.log(`${d}  ${String(rows.length).padStart(5)}  ${(sold / seats * 100).toFixed(1).padStart(5)}  ${String(asp).padStart(5)}  ${have ? String(have).padStart(5) : '    -'}  ${path.basename(file)}${skipped ? ` (${skipped} rows unreadable)` : ''}${dup ? ` (+${dup} other file(s) for this day)` : ''}${save ? '' : '  [kept, already in DB]'}`);
  }
  if (ignored.length) console.log(`\nIgnored ${ignored.length} file(s):\n  ` + ignored.join('\n  '));
  console.log(`\n${dates.length} day(s) found, ${toSave.length} to save.`);

  if (!apply) { console.log('Dry run: nothing written. Add --apply to save.'); return; }
  for (const d of toSave) {
    const n = await saveDay(d, byDay.get(d).rows);
    console.log(`saved ${d}: ${n} rows`);
  }
  console.log('Done.');
})().catch((e) => { console.error(e.message); process.exit(1); });
