# Inspection Reminders: How It Works

Everything about the two daily WhatsApp inspection reminders, in one place.

---

## 1. Summary

| | Morning reminder | Evening reminder |
|---|---|---|
| **Cron** | `0 12 * * *` → **12:00 PM** daily | `30 21 * * *` → **9:30 PM** daily |
| **Timezone** | `Asia/Kolkata` (env `INSPECTION_TIMEZONE`) | same |
| **Job name** | `post-trip-noon` | `pre-trip-night` |
| **Inspection type** | **Post-Trip** | **Pre-Trip** |
| **Trip date checked** | **Yesterday** (`offsetDays: -1`) | **Today** (`offsetDays: 0`) |
| **Status filter** | `Scheduled` | `Scheduled` |
| **Message header** | `Morning Pending Inspections` | `Evening Pending Inspections` |

In both jobs, "pending" means a row that is still `status = 'Scheduled'` (not yet completed).

No LLM or Gemini is involved. Each job reads the database and posts one WhatsApp message.

**Why yesterday for post-trip?** The vehicle reaches base the next morning, so the post-trip form that is still pending carries the previous day's trip date.

---

## 2. Where the code lives

| File | Role |
|---|---|
| [src/scheduler/inspectionScheduler.js](src/scheduler/inspectionScheduler.js) | All the logic: crons, query, filtering, message, send |
| [src/scheduler/sentStore.js](src/scheduler/sentStore.js) | Dedup store, so an id is never sent twice |
| [src/whatsapp/client.js](src/whatsapp/client.js) | `sendToGroupByName()`, which reuses the existing WhatsApp socket |
| [src/config/index.js](src/config/index.js) | `config.inspection.*` env settings |
| [src/index.js](src/index.js) | Startup: calls `schedule()` and starts the admin server |
| [src/adminServer.js](src/adminServer.js) | Manual trigger HTTP endpoint |

Everything runs inside the existing Node WhatsApp gateway process. There is no separate service and no second WhatsApp connection.

---

## 3. Data source

Table: **`inspection_submissions`** (Supabase, read through the existing client).

The table has no "scheduled date" or "inspection type" column, so both are derived:

| Derived field | Source column | Rule | Example |
|---|---|---|---|
| **Trip date** | `trip_id` | 8-digit suffix after the last `_` | `1546_20260803` → `2026-08-03` |
| **Type** | `form_version_id` | case-insensitive substring `post-trip` / `pre-trip` (post-trip is checked first) | `pre-trip-base-hyd-inspection-v3` → `Pre-Trip` |

---

## 4. The query

```js
supabase
  .from('inspection_submissions')
  .select('submission_id, vehicle_number, trip_id, form_version_id, status')
  .eq('status', 'Scheduled')
  .ilike('form_version_id', `%${type.toLowerCase()}%`)   // '%post-trip%' or '%pre-trip%'
  .like('trip_id', `%_${YYYYMMDD}`);                      // e.g. '%_20261209'
```

The equivalent SQL, for example the morning run on 10 Dec 2026:

```sql
SELECT submission_id, vehicle_number, trip_id, form_version_id, status
FROM inspection_submissions
WHERE status = 'Scheduled'
  AND form_version_id ILIKE '%post-trip%'
  AND trip_id LIKE '%_20261209';      -- yesterday
```

Evening run on 10 Dec 2026:

```sql
SELECT submission_id, vehicle_number, trip_id, form_version_id, status
FROM inspection_submissions
WHERE status = 'Scheduled'
  AND form_version_id ILIKE '%pre-trip%'
  AND trip_id LIKE '%_20261210';      -- today
```

After fetching, the rows are re-checked exactly in JS with `deriveType()` and `deriveDateFromTripId()`, because `LIKE` is only an approximation. In SQL, `_` is a single-character wildcard, so the DB filter is slightly looser than the exact rule.

"Today" and "yesterday" are computed in the configured timezone (IST), not the server's local time.

---

## 5. Step-by-step flow (`runJob`)

1. **Compute the target date:** today or yesterday in IST, as `YYYY-MM-DD`.
2. **Query** Supabase (section 4). If the query fails, the error is logged and the job stops. Nothing is sent.
3. **Exact filter:** keep only rows whose derived type and date match exactly.
4. **Dedup:** load `sent_ids.json` and drop any `submission_id` that was already sent.
5. **If nothing is left:** log `newly_triggered=0` and stop. **No message is sent** (no "all clear" message either).
6. **Build the message** (section 6).
7. **Send** to the WhatsApp group with `sendToGroupByName()`.
8. **On success:** add those `submission_id`s to `sent_ids.json`.
   **On failure:** log the error and do **not** mark them sent, so a manual re-run can retry.

Every run logs one line:
```
[InspectionScheduler] post-trip-noon (Post-Trip, 2026-12-09) — found=5 skipped=1 newly_triggered=4 failures=0
```

---

## 6. The WhatsApp message

Format:
```
<Header>: <Month D, YYYY> (<N> pending)
<vehicle_number>
<vehicle_number>
...

@917896890802
```

Example (morning):
```
Morning Pending Inspections: December 9, 2026 (3 pending)
TG13T3621
TG13T1234
TG13T9876

@917896890802
```

- One line per vehicle, showing the `vehicle_number` only.
- The date shown is the **trip date**, not the send date. For the morning message it is yesterday.
- `@mentions` come from `INSPECTION_MENTION_NUMBERS`. Each number is put in the text and also passed in the Baileys `mentions` array, which is what actually notifies the person.

---

## 7. Which group it is sent to

`sendToGroupByName(INSPECTION_WA_GROUP, ...)`:
- Fetches every group the bot is in (`groupFetchAllParticipating`).
- Picks the **first** group whose name **contains** the value, case-insensitive. The default is `Inspection Reminders`.
- If no group matches, it throws an error, which is logged as a failure and nothing is marked sent.
- It reuses the live socket. If WhatsApp is not connected at that moment, it throws `WhatsApp socket not ready`.

---

## 8. Dedup store

- File: `<STORAGE_DIR>/inspection-reminders/sent_ids.json` (default `./storage/inspection-reminders/sent_ids.json`)
- A JSON array of every `submission_id` ever sent successfully. It survives restarts.
- It is never pruned, so the file grows slowly over time.
- To make the bot resend a vehicle, remove its `submission_id` from this file.

---

## 9. Configuration (`.env`)

| Var | Default | Meaning |
|---|---|---|
| `INSPECTION_WA_GROUP` | *(empty)* | Group name substring. **If empty, the reminders are disabled** (an error is logged and no crons are registered). |
| `INSPECTION_TIMEZONE` | `Asia/Kolkata` | Timezone for the crons and for "today/yesterday" |
| `INSPECTION_MENTION_NUMBERS` | *(empty)* | Comma-separated numbers, digits only with the country code, e.g. `917896890802` |
| `GATEWAY_ADMIN_PORT` | `8091` | Port for the manual trigger endpoint |
| `STORAGE_DIR` | `./storage` | Parent folder of the dedup store |

---

## 10. Manual trigger (testing)

The admin server listens on `127.0.0.1` only:

```bash
curl "http://localhost:8091/trigger?job=post-trip"   # same as the 12 PM job (yesterday's Post-Trip)
curl "http://localhost:8091/trigger?job=pre-trip"    # same as the 9:30 PM job (today's Pre-Trip)
```

It returns `202` right away. Check the logs for the result. A manual run uses the same dedup store, so ids that were already sent are skipped.

---

## 11. Startup

In [src/index.js](src/index.js), `scheduleInspectionJobs()` and `startAdminServer()` run inside a `try/catch`. A setup error therefore cannot take down the WhatsApp connection. The crons register immediately, before WhatsApp finishes connecting. They only need the socket when they fire.

---

## 12. Gotchas

- **No automatic retry.** If a send fails (WhatsApp disconnected, group not found), the next scheduled run looks at a *different* date. Those vehicles are only retried if you hit the manual trigger **on the same calendar day (IST)**, because the manual run recomputes today and yesterday at the moment it runs.
- **Missed cron = missed reminder.** If the process is down at 12:00 or 21:30, node-cron does not catch up. Use the manual trigger.
- **Only new ids are sent.** If a vehicle was already reported and is still pending, it is not reported again.
- **The morning message goes out at noon**, not early morning.
- **Group match is a substring match.** If two groups contain the name, the first one returned wins.
