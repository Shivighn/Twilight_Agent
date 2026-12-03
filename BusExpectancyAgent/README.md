# Bus Expectancy Agent (Terminal 44)

Every morning this agent answers two questions for Terminal 44 (T44):

1. **How many buses will come tonight?** A total with a range, split by hour slot and by operator, plus the buses that are due but likely to miss.
2. **Who should the team call?** A scored call list: operators first, then drivers.

It only **reads** the T44 database, inside a read-only transaction. Its results are files in `out/`. It needs no WhatsApp connection and has no server or port.

---

## Run it

```bash
npm install            # once
npm run daily          # = npm run dataset && npm run run
```

| Command | What it does |
|---|---|
| `npm run dataset` | Reads the database and writes `out/dataset.json` |
| `npm run run` | Agent + expectancy + 28-day backtest; writes `out/report-<date>.md` and the `.json` files |
| `npm run agent` | Call list only (`out/priority-<date>.json`) |
| `npx ts-node --transpile-only src/run.ts 2026-12-05` | Runs it for a specific date |

`.env` (never commit it):

```
T44_DB_HOST=...   T44_DB_PORT=6543   T44_DB_USER=...   T44_DB_PASSWORD=...   T44_DB_NAME=postgres
```

On the VPS, schedule it at **4:30 AM IST = 23:00 UTC**: `0 23 * * * cd ~/BusExpectancyAgent && npm run daily`

---

## Files

```
BusExpectancyAgent/
├── src/
│   ├── 1-dataset.ts     Stage 1: database → out/dataset.json
│   ├── 2-agent.ts       Stage 2: the "brain" → call list (priority set)
│   ├── 3-expectancy.ts  Stage 3: chance per bus → tonight's expectancy
│   ├── common.ts        Shared: day maths, holidays, operator names, time slots
│   └── run.ts           Runs stages 2 + 3 + backtest, writes the report
├── out/                 All results (git-ignored)
├── docs/                Background: analysis, scoring criteria, comparison notes
├── .env                 Database login (git-ignored)
└── package.json
```

### Output files (`out/`)

| File | Contents |
|---|---|
| `dataset.json` | Every bus visit and every recorded reason since 1 Oct |
| `priority-<date>.json` | The call list: each item with its score, `calc` (the score's sum) and `why` |
| `expectancy-<date>.json` | Every known bus with its `chance`, usual time, slot and `calc`, plus the totals |
| `backtest-<date>.json` | The model's own error over the last 28 days |
| `report-<date>.md` | Everything above in one readable report |

---

## How it works

```
T44 database ──▶ 1-dataset ──▶ dataset.json ──▶ 2-agent ──▶ call list
  (read-only)                                       │
                                                    ▼
                                             3-expectancy ──▶ chance per bus ──▶ total for tonight
                                                    │
                                                    ▼
                                         run.ts: backtest + report.md
```

Every stage uses **only data from before the target day**, so the backtest is fair: it never sees the answer.

### Stage 1: dataset (`1-dataset.ts`)

Reads two tables:

| Table | Becomes | One row = |
|---|---|---|
| `terminal_bus_bay_display` (status `departed`) | `visits` | a bus's **first** check-in on a business day: `{bus, op, day, min}` |
| `terminal_missed_reasons` | `reasons` | what the team was told when a bus didn't come: `{bus, day, code, note}` |

Data conventions:
- **Business day** runs from 4 AM to 4 AM IST, so a 1 AM arrival belongs to the previous night.
- **`min`** is minutes after 4 AM: 960 is 8 PM, 1200 is midnight.
- **Bus numbers** are upper-cased with spaces removed.
- **Operator names** are merged into one key, so "Vikram travels" and "Vikram" both become `vikram` (`opKey` in `common.ts`).
- Driver names and phone numbers are **not** read.

### Stage 2: the agent (`2-agent.ts`, `buildPriority`)

**1. Profile every bus**

| Field | How it is worked out |
|---|---|
| Category | **Regular**: came on 4 or more days in the last 42. **New**: first seen in the last 14 days. **One-off**: came only 1–2 times. **Occasional**: anything else. |
| Cycle | Median gap between its visits ("every 2 days"); 7 if a reason says it runs weekly |
| Missed | How many due trips have passed since its last visit |
| Usual time | Median of its last 10 arrival times |
| Status | `arrived_recently`, `skipped_one`, `stopping` (gone 14 days or less), `lost` (15–42 days), or `gone_long` |

**2. Read the reasons.** `classifyReason()` turns each code and free-text note into one kind: not reachable, coming, leave, halt, opposite route, weekly, commercial decision, route changed, and so on.

**3. Snooze.** If the latest reason says the bus won't come, it isn't chased until that ends:

| Reason | Snoozed for |
|---|---|
| Leave | 4 days, or the length stated in the note |
| Halt | 3 days |
| Opposite route | 2 days |
| Weekly | 7 days |
| Coming tomorrow | Until that day |

**4. Operator calls**, checked first:

| Trigger | Score |
|---|---|
| Lost operator: no bus for 15–42 days, but came on 4+ days before | 50 + 2 × days it came + 10 if gone 21 days or less |
| Losing fleet: half or more of its regular buses stopped | share stopped × 50 + 6 per bus stopped (max 5) + freshness + 3 per peak bus lost |
| Big operator declining: its due-day return rate fell 10+ points in 2 weeks | the drop, in points |
| Peak shift: its 8–10 PM buses fell to 75% or less of the usual weekly count | buses lost per week × 8 |

When an operator gets a call, its buses are **not** listed again as driver calls.

**5. Driver calls**, for a regular bus that missed 2 or more due trips. Six parts are added up, out of 110, and scaled to 100:

| Part | Points |
|---|---|
| Regularity | visits in 28 days ÷ 14 × 30 (max 30) |
| Missed trips | 2 → 15, 3 → 22, 4+ → 30 |
| Follow-up | nobody asked, said coming but didn't, or operator decision → 20; not reachable 3+ times → 15; reason over a week old → 10; fresh reason → 0 |
| Freshness | stopped within 7 days → 10, else 5 |
| Operator size | big six → 2, 10+ regular buses → 5, smaller → 10 |
| Slot | 8–10 PM → 10, 10 PM–12 AM or before 8 PM → 6, after 12 AM → 3 |

A bus that still comes but has moved into a worse time slot is scored old-slot weight × 10 + operator size points (about 30–40).

**6. Sort:** operator calls first, then driver calls, each by score. Regular buses lost 15–42 days ago go on a separate win-back list that isn't scored.

The **big six** (FlixBus, KSRTC, TGSRTC, IntrCity, APSRTC, KKRTC) aren't chased bus by bus, because their losses are usually network decisions.

### Stage 3: expectancy (`3-expectancy.ts`, `buildExpectancy`)

Each known bus (seen in the last 14 days) gets a **chance of coming tonight**:

```
chance = operator base rate × this bus's own multiplier
```

| Step | Meaning |
|---|---|
| **Operator base rate** | Of this operator's buses with the same cycle and the same days since their last visit, how many came back. Recent days count more (14-day half-life, 42-day lookback). |
| **Own multiplier** | This bus's own record on its due days, blended with 4 typical due days for its operator, divided by the operator's typical rate. A reliable bus is above 1; an unreliable one is below 1. |
| **Adjustments** | Today's recorded reason (halt → 9%, coming → 70%, opposite route or leave → 37%). Snoozed bus → at most 10%. Operator on the operator-call list → at most 3%. Final range 1–97%. |

Then:
- **Total** = sum of all known buses' chances + an estimate for brand-new buses. Today that's 71.1 + 7.8 = 78.9. It's a sum, not a count: a bus at 20% adds 0.2.
- **Range** = total ± 2 × spread.
- **By slot and by operator** = the same sum, grouped.
- **Likely missed** = buses due tonight with a chance **under 40%**.

Every bus's `calc` field spells out this arithmetic in words.

### `run.ts`: backtest and report

It replays the model for every day from 2 Nov to the last day in the data, each day using only earlier data. It measures:
- the average error in the daily total, per slot and for the peak
- the bias
- how often "likely missed" buses really didn't come
- calibration: of the buses given a 70–80% chance, how many came

It then writes `report-<date>.md`.

---

## Constants worth knowing (`common.ts`, `3-expectancy.ts`)

| Constant | Value | Used for |
|---|---|---|
| `HOLIDAYS` | 7–9 Nov (Diwali) | Left out of every rate, gap and due day |
| `BIG_OPERATORS` | flixbus, ksrtc, tgsrtc, intrcitysmartbus, apsrtc, kkrtc | Watched, not chased |
| Slots | before 8 PM, 8–9, 9–10, 10–11, 11–12, after 12 AM | Peak = 8–10 PM |
| `HALF_LIFE` / `LOOKBACK` | 14 / 42 days | How fast old visits stop counting |
| `PRIOR_DUE_DAYS` | 4 | How much a bus's own short record is trusted |
| Likely-missed cut-off | 40% | `3-expectancy.ts` |
| Data start | 1 Oct 2026 | `FROM` in `1-dataset.ts` |

The scoring weights are hand-picked starting values, not learned from data. To change them, edit `2-agent.ts`. The `calc` text updates automatically.

---

## FleetZen's "Today's Expectancy", for comparison

FleetZen lists every bus seen on day **D−2, D−4 or D−6** (even days only), counted once:
- **Arrived 2d ago:** its last visit among those days was D−2.
- **Missed:** its last visit was D−4 or D−6.

Visits on the odd days in between aren't checked, so a bus that came yesterday can still show as "missed". On 3 Dec it listed 121 buses (62 + 59). Over the 28 backtest nights, 96 buses came on average (62 to 121). FleetZen's list is built for chasing buses, not for predicting the count.

The source is `getMissedBusesForDays()` in `twilight-fleetzen-backend/src/terminal44/terminal44.service.ts`.

---

## Safety

- Database access is `BEGIN READ ONLY`. The agent can't write, update or delete anything.
- Results are files only. `.env` and `out/` are git-ignored.
- It doesn't affect the WhatsApp gateway, the driver-orders agent or any other pm2 process. It's a separate Node project with its own `node_modules`.
