/**
 * public.t44_flix_daily_report in the T44 database: one row per trip date
 * (migrations/2026-12-15_t44_flix_daily_report.sql).
 * Connection: T44_DB_HOST / T44_DB_PORT / T44_DB_USER / T44_DB_PASSWORD / T44_DB_NAME,
 * the same as src/todayOccupancy/store.js.
 */
const { Client } = require('pg');

const TABLE = 'public.t44_flix_daily_report';

async function withDb(fn) {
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
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

/** A sheet for `tripDate` arrived: store its planned buses (replaces an earlier sheet). */
function saveSheet(tripDate, plan) {
  return withDb((c) => c.query(
    `insert into ${TABLE} (trip_date, plan, expected) values ($1, $2, $3)
     on conflict (trip_date) do update set plan = excluded.plan, expected = excluded.expected, updated_at = now()`,
    [tripDate, JSON.stringify(plan), plan.length]
  ));
}

/** The day's row, or null. */
function getDay(tripDate) {
  return withDb(async (c) => (await c.query(`select * from ${TABLE} where trip_date = $1`, [tripDate])).rows[0] || null);
}

/**
 * Claims the day for sending: true only for the first caller (report_sent_at was empty).
 * This is the duplicate check: a second run, or one at the same moment, gets false.
 */
function claimSend(tripDate, group) {
  return withDb(async (c) => (await c.query(
    `update ${TABLE} set report_sent_at = now(), report_group = $2, updated_at = now()
     where trip_date = $1 and report_sent_at is null returning trip_date`,
    [tripDate, group]
  )).rowCount === 1);
}

/** Sending failed after the claim: free the day again so a retry can send it. */
function releaseSend(tripDate) {
  return withDb((c) => c.query(`update ${TABLE} set report_sent_at = null, updated_at = now() where trip_date = $1`, [tripDate]));
}

/** Counts and per-bus detail of the report. */
function saveResult(tripDate, s, result) {
  return withDb((c) => c.query(
    `update ${TABLE} set expected = $2, arrived = $3, missed = $4, unexpected = $5, result = $6, updated_at = now()
     where trip_date = $1`,
    [tripDate, s.expected, s.arrived, s.missed, s.unexpected, JSON.stringify(result)]
  ));
}

/**
 * No sheet for the day: records it and returns true only the first time,
 * so the "Can't find the Flix Excel" message is sent once per day.
 */
function claimNoSheet(tripDate) {
  return withDb(async (c) => (await c.query(
    `insert into ${TABLE} (trip_date, no_sheet_notified_at) values ($1, now())
     on conflict (trip_date) do update set no_sheet_notified_at = now(), updated_at = now()
       where ${TABLE}.no_sheet_notified_at is null and ${TABLE}.plan = '[]'::jsonb
     returning trip_date`,
    [tripDate]
  )).rowCount === 1);
}

module.exports = { saveSheet, getDay, claimSend, releaseSend, saveResult, claimNoSheet };
