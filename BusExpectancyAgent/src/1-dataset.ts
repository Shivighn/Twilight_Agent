/*
 * Stage 1 â€” dataset. Reads Terminal 44's database (T44_DB_*) in a READ ONLY
 * transaction and writes out/dataset.json: every bus visit (one per bus per
 * business day, its first check-in) and every missed-bus reason the ground
 * team recorded, from 1 Oct 2026. Nothing is written to the database.
 * Driver names and phone numbers are not read.
 *
 * Usage (from twilight-fleetzen-backend/):
 *   npx ts-node --transpile-only scripts/t44-expectancy/1-dataset.ts
 */
require('dotenv').config({ path: [`${process.cwd()}/.env.local`, `${process.cwd()}/.env`], quiet: true });
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';
import { Dataset, opKey } from './common';

const FROM = '2026-10-01';

async function main() {
  const c = new Client({
    host: process.env.T44_DB_HOST,
    user: process.env.T44_DB_USER,
    password: process.env.T44_DB_PASSWORD,
    database: process.env.T44_DB_NAME,
    port: Number(process.env.T44_DB_PORT),
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  await c.query('begin read only');
  try {
    // Business day = IST time minus 4 h. Only finished days (before today's business day).
    const visits = await c.query(
      `with v as (
         select upper(replace(b.bus_number, ' ', '')) as bus, o.name as op,
                ((b.scheduled_arrival at time zone 'Asia/Kolkata') - interval '4 hours') as t
         from terminal_bus_bay_display b
         join terminal_operators o on o.id = b.operator_id
         where b.status = 'departed')
       select distinct on (bus, t::date) bus, op, t::date::text as day,
              (extract(hour from t) * 60 + extract(minute from t))::int as min
       from v
       where t::date >= $1::date
         and t::date < ((now() at time zone 'Asia/Kolkata') - interval '4 hours')::date
       order by bus, t::date, t`,
      [FROM],
    );
    const reasons = await c.query(
      `select upper(replace(bus_key, ' ', '')) as bus, expected_day::text as day, reason_code as code, note
       from terminal_missed_reasons
       where expected_day >= $1::date
       order by expected_day`,
      [FROM],
    );
    // Night-slot sales per business day (Sivapurna + T44 Lite), used to learn slot weights.
    let sales: { day: string; slots: any[] }[] = [];
    try {
      await c.query('savepoint s');
      const r = await c.query(
        `select report_date::text as day, slots from terminal_daily_sales_reports where report_date >= $1::date order by report_date`,
        [FROM],
      );
      sales = r.rows.map((x) => ({ day: x.day, slots: typeof x.slots === 'string' ? JSON.parse(x.slots) : x.slots || [] }));
    } catch (err: any) {
      await c.query('rollback to savepoint s');
      console.warn(`Sales report not read (${err.message}); slot weights fall back to defaults.`);
    }
    // Display name per operator key = its most common spelling.
    const names = new Map<string, Map<string, number>>();
    for (const v of visits.rows) {
      const k = opKey(v.op);
      if (!names.has(k)) names.set(k, new Map());
      names.get(k)!.set(v.op, (names.get(k)!.get(v.op) ?? 0) + 1);
    }
    const operators: Record<string, string> = {};
    for (const [k, m] of names) operators[k] = [...m].sort((a, b) => b[1] - a[1])[0][0];

    const days = visits.rows.map((v) => v.day).sort();
    const data: Dataset = {
      from: FROM,
      to: days[days.length - 1],
      generatedAt: new Date().toISOString(),
      operators,
      visits: visits.rows.map((v) => ({ bus: v.bus, op: opKey(v.op), day: v.day, min: v.min })),
      reasons: reasons.rows,
      sales,
    };
    const out = path.join(__dirname, '..', 'out');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'dataset.json'), JSON.stringify(data));
    console.log(
      `dataset.json: ${data.visits.length} visits, ${new Set(data.visits.map((v) => v.bus)).size} buses, ` +
        `${Object.keys(operators).length} operators, ${data.reasons.length} reasons, ${sales.length} sales days, ${data.from} to ${data.to}`,
    );
  } finally {
    await c.query('rollback');
    await c.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

