/**
 * Saves the daily Today's Occupancy report (todaysOccupancy_byBus.csv) into
 * the Terminal 44 database, table public.t44_todays_occupancy_dailyreport_data — one row per
 * bus per report_date. A re-run on the same day replaces that day's rows
 * (delete + insert in one transaction), so a bus that drops out of a re-run
 * doesn't linger.
 *
 * CSV columns: Bus Number, Operator, Route, Dep Hyd, Jadcherla, Seats sold, ASP
 *   "Seats sold" "28/37"          -> seats_sold 28, total_seats 37
 *   "Jadcherla"  "06-Oct 21:50 (est)" -> jadcherla_at (IST, year from report_date), jadcherla_estimated
 *   "Dep Hyd"    "18:20" or ""    -> dep_hyd (null when several Redbus services matched)
 *
 * Connection: T44_DB_HOST / T44_DB_PORT / T44_DB_USER / T44_DB_PASSWORD / T44_DB_NAME
 * (same database the BusExpectancyAgent call list is pushed to).
 */
const { Client } = require('pg');

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const toInt = (v) => {
  const s = String(v ?? '').replace(/[^\d.-]/g, '');
  if (s === '') return null;
  const n = Math.round(Number(s));
  return Number.isFinite(n) ? n : null;
};

/** "06-Oct 21:50 (est)" + report "2026-10-06" -> { at: "2026-10-06T21:50:00+05:30", estimated: true } */
function parseJadcherla(text, reportDate) {
  const s = String(text || '').trim();
  const m = /^(\d{1,2})-([A-Za-z]{3})\s+(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return { at: null, estimated: /\(est\)/i.test(s) };
  const month = MONTHS[m[2].toLowerCase()];
  if (!month) return { at: null, estimated: /\(est\)/i.test(s) };
  const [ry, rm] = reportDate.split('-').map(Number);
  // The CSV has no year: use the report's year, rolling forward when the
  // arrival is in January of a December report (overnight on 31 Dec).
  const year = month < rm && rm - month > 6 ? ry + 1 : ry;
  return {
    at: `${year}-${pad(month)}-${pad(m[1])}T${pad(m[3])}:${m[4]}:00+05:30`,
    estimated: /\(est\)/i.test(s),
  };
}

/** One CSV row (array, in header order) -> table row, or null if unusable. */
function toRow(headers, values, reportDate) {
  const get = (name) => {
    const i = headers.indexOf(name);
    return i === -1 ? '' : String(values[i] ?? '').trim();
  };
  const busNumber = get('Bus Number');
  const seats = /^(\d+)\s*\/\s*(\d+)$/.exec(get('Seats sold'));
  if (!busNumber || !seats) return null;
  const dep = /^(\d{1,2}):(\d{2})$/.exec(get('Dep Hyd'));
  const jad = parseJadcherla(get('Jadcherla'), reportDate);
  return {
    report_date: reportDate,
    bus_number: busNumber,
    operator: get('Operator') || null,
    route: get('Route') || null,
    dep_hyd: dep ? `${pad(dep[1])}:${dep[2]}:00` : null,
    jadcherla_at: jad.at,
    jadcherla_estimated: jad.estimated,
    seats_sold: Number(seats[1]),
    total_seats: Number(seats[2]),
    asp: toInt(get('ASP')),
  };
}

function buildRows(csvRows, reportDate) {
  const [headers, ...data] = csvRows;
  if (!headers) return { rows: [], skipped: 0 };
  const byBus = new Map(); // same bus twice in one CSV -> keep the last (unique key is day+bus)
  let skipped = 0;
  for (const values of data) {
    const r = toRow(headers.map((h) => String(h).trim()), values, reportDate);
    if (r) byBus.set(r.bus_number, r);
    else skipped++;
  }
  return { rows: [...byBus.values()], skipped };
}

const COLS = ['report_date', 'bus_number', 'operator', 'route', 'dep_hyd', 'jadcherla_at', 'jadcherla_estimated', 'seats_sold', 'total_seats', 'asp'];

/** Replace the day's rows. Returns the number of rows written. Throws on failure (nothing half-written). */
async function saveDay(reportDate, rows) {
  const { T44_DB_HOST, T44_DB_PORT, T44_DB_USER, T44_DB_PASSWORD, T44_DB_NAME } = process.env;
  if (!T44_DB_HOST || !T44_DB_USER || !T44_DB_NAME) throw new Error('T44_DB_HOST / T44_DB_USER / T44_DB_NAME not set in .env');
  const c = new Client({
    host: T44_DB_HOST,
    port: Number(T44_DB_PORT || 5432),
    user: T44_DB_USER,
    password: T44_DB_PASSWORD,
    database: T44_DB_NAME,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 20000,
  });
  await c.connect();
  try {
    await c.query('begin');
    await c.query('delete from public.t44_todays_occupancy_dailyreport_data where report_date = $1', [reportDate]);
    for (const r of rows) {
      await c.query(
        `insert into public.t44_todays_occupancy_dailyreport_data (${COLS.join(', ')}) values (${COLS.map((_, i) => `$${i + 1}`).join(', ')})`,
        COLS.map((k) => r[k])
      );
    }
    await c.query('commit');
    return rows.length;
  } catch (err) {
    await c.query('rollback').catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

module.exports = { buildRows, saveDay, parseJadcherla };
