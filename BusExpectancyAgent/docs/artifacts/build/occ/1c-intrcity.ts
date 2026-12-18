/*
 * IntrCity trips (our own buses) from the main database (DB_* in the repo's root .env). READ ONLY.
 * Writes ic_trips.json: every IntrCity trip departing 30 Sep 2026 onward, with seats sold / total and revenue.
 * 2-analyze.js matches them to buses that stopped at T44 (vehicle number + latest departure before the stop).
 */
require('dotenv').config({ path: [`${__dirname}/../../../../../.env`], quiet: true });
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';

(async () => {
  const c = new Client({
    host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME, port: Number(process.env.DB_PORT), ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  await c.query('begin read only');
  try {
    const rows = (await c.query(
      `select t.trip_id, t.service_id, s.service_name, s.source_city as src, s.destination_city as dst,
              upper(replace(t.vehicle_number, ' ', '')) as bus,
              to_char(t.departure_datetime at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI') as dep,
              t.trip_status as status, t.seats_sold, t.total_seats, t.total_revenue
       from trips t join services s on s.service_id = t.service_id
       where s.aggregator = 'intrcity'
         and (t.departure_datetime at time zone 'Asia/Kolkata')::date >= date '2026-09-30'
       order by t.departure_datetime`)).rows;
    fs.writeFileSync(path.join(__dirname, 'ic_trips.json'), JSON.stringify(rows));
    console.log(`ic_trips.json: ${rows.length} trips, ${rows[0]?.dep} .. ${rows[rows.length - 1]?.dep}`);
  } finally {
    await c.query('rollback');
    await c.end();
  }
})();
