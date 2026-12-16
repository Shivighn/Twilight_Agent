-- Flix daily report (src/flixPlan/): one row per trip date.
-- Run in the T44 database (the same one as t44_todays_occupancy_dailyreport_data
-- and t44_call_list: T44_DB_HOST in .env). Safe to re-run.
--
-- Flow
--   1. Flix posts the day's .xlsx in the Flix sheet WhatsApp group
--      -> row upserted: plan, expected. The .xlsx itself is kept on the server in
--      data/flix_plan/sheets/<trip_date>.xlsx (the report is built on it).
--      A sheet posted again for the same day replaces both.
--   2. Next morning (FLIX_PLAN_RUN_TIME) the report for that day is built on that same
--      Excel (summary on top, Status / In Time / Out Time, unexpected buses at the bottom)
--      and sent to the report group.
--      Before sending, report_sent_at is claimed in one statement
--      (update ... where report_sent_at is null), so a day is never sent twice,
--      even by two runs at the same moment.
--   3. No sheet for the day -> "Can't find the Flix Excel" message once, no_sheet_notified_at set.

create table if not exists public.t44_flix_daily_report (
  trip_date             date primary key,
  plan                  jsonb not null default '[]'::jsonb,  -- [{line, uid, from, to, dep, vehicle, partner, break}]
  expected              integer,                   -- planned buses in the sheet
  arrived               integer,                   -- planned buses found in the T44 app that day
  missed                integer,                   -- expected - arrived
  unexpected            integer,                   -- Flix buses that came but were not in the sheet
  result                jsonb,                     -- {buses: [{line, vehicle, break, dep, status, in, out}], unexpected: [...]}
  report_group          text,
  report_sent_at        timestamptz,               -- set once the report went out: the duplicate check
  no_sheet_notified_at  timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

comment on table public.t44_flix_daily_report is
  'Flix plan vs Terminal 44, one row per trip date. Written by the WhatsApp gateway (src/flixPlan/).';
