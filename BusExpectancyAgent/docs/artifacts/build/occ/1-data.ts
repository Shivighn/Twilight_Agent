/*
 * Occupancy vs ASP vs revenue — data pull. READ ONLY (begin read only ... rollback).
 * Writes occ_data.json next to this file:
 *   sales: terminal_daily_sales_reports (slot revenue + bus count per business day)
 *   occ:   t44_todays_occupancy_dailyreport_data (Redbus seats sold / total / ASP per bus per day)
 *   visits: departed buses per business day with first check-in minute (for slot + operator)
 * From 1 Oct 2026.
 */
require('dotenv').config({ path: [`${process.cwd()}/.env.local`, `${process.cwd()}/.env`], quiet: true });
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';

const FROM = '2026-10-01';

(async () => {
  const c = new Client({
    host: process.env.T44_DB_HOST, user: process.env.T44_DB_USER, password: process.env.T44_DB_PASSWORD,
    database: process.env.T44_DB_NAME, port: Number(process.env.T44_DB_PORT), ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  await c.query('begin read only');
  try {
    const sales = (await c.query(
      `select report_date::text as day, slots from terminal_daily_sales_reports where report_date >= $1::date order by report_date`, [FROM])).rows
      .map((x: any) => ({ day: x.day, slots: typeof x.slots === 'string' ? JSON.parse(x.slots) : x.slots || [] }));
    const occ = (await c.query(
      `select report_date::text as day, upper(replace(bus_number,' ','')) as bus, operator, route,
              to_char(jadcherla_at at time zone 'Asia/Kolkata','HH24:MI') as jad, jadcherla_estimated as est,
              seats_sold, total_seats, asp
       from public.t44_todays_occupancy_dailyreport_data where report_date >= $1::date order by report_date`, [FROM])).rows;
    const visits = (await c.query(
      `with v as (
         select upper(replace(b.bus_number,' ','')) as bus, o.name as op,
                ((b.scheduled_arrival at time zone 'Asia/Kolkata') - interval '4 hours') as t,
                extract(epoch from (b.scheduled_departure - b.scheduled_arrival))/60 as stay
         from terminal_bus_bay_display b join terminal_operators o on o.id = b.operator_id
         where b.status = 'departed')
       select distinct on (bus, t::date) bus, op, t::date::text as day,
              (extract(hour from t)*60 + extract(minute from t))::int + 240 as min, round(stay)::int as stay
       from v where t::date >= $1::date
         and t::date < ((now() at time zone 'Asia/Kolkata') - interval '4 hours')::date
       order by bus, t::date, t`, [FROM])).rows;
    const out = { from: FROM, generatedAt: new Date().toISOString(), sales, occ, visits };
    fs.writeFileSync(path.join(__dirname, 'occ_data.json'), JSON.stringify(out));
    const days = (a: any[]) => { const d = [...new Set(a.map((x) => x.day))].sort(); return `${d.length} days ${d[0]}..${d[d.length - 1]}`; };
    console.log(`sales ${days(sales)} | occ ${occ.length} rows, ${days(occ)} | visits ${visits.length}, ${days(visits)}`);
  } finally {
    await c.query('rollback');
    await c.end();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
