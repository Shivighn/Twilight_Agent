/*
 * Stage 5: push the day's call list into Supabase (public.t44_call_list).
 * Runs out/calllist-<D>.sql as-is: it deletes that day's rows and inserts the new ones
 * in one transaction, so running it twice is safe.
 *
 * Usage: npx ts-node --transpile-only src/5-push.ts [YYYY-MM-DD]   (default: the day after the dataset)
 */
require('dotenv').config({ path: [`${process.cwd()}/.env.local`, `${process.cwd()}/.env`], quiet: true });
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';
import { addDays } from './common';

const OUT = path.join(__dirname, '..', 'out');

async function main() {
  const data = JSON.parse(fs.readFileSync(path.join(OUT, 'dataset.json'), 'utf8'));
  const D = process.argv[2] ?? addDays(data.to, 1);
  const file = path.join(OUT, `calllist-${D}.sql`);
  if (!fs.existsSync(file)) throw new Error(`Missing ${file}. Run: npm run calllist -- ${D}`);
  const sql = fs.readFileSync(file, 'utf8');

  const c = new Client({
    host: process.env.T44_DB_HOST,
    user: process.env.T44_DB_USER,
    password: process.env.T44_DB_PASSWORD,
    database: process.env.T44_DB_NAME,
    port: Number(process.env.T44_DB_PORT),
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  try {
    await c.query(sql);
    const r = await c.query(
      `select call_type, count(*)::int as n from public.t44_call_list where target_day = $1 group by 1 order by 1`, [D]);
    console.log(`Pushed ${D} to t44_call_list: ${r.rows.map((x) => `${x.n} ${x.call_type}`).join(', ')}`);
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

main().catch((e) => { console.error(`Push failed: ${e.message}`); process.exit(1); });
