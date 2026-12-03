# Terminal 44: Today's Expectancy revamp, analysis and proposal

**Status:** analysis only, waiting for approval. No code, schema or data was changed.
**Data:** Terminal44 database (`dxcmvzlfvwtpsejkmpoy`), read inside `BEGIN READ ONLY`, on 1 Dec 2026.
**Window:** **1 Oct – 30 Nov 2026 only.** September is left out of every figure, because operators were still joining the terminal then.
**Brief:** `docs/plans/T44TodaysExpectancyMythoughts.txt`.

Labels used below:
- **[Observed]**: measured in the data.
- **[Backtest]**: measured by replaying past days with only the data available before each day.
- **[Assumption]**: not proven by the data; needs your confirmation.

---

## 0. Summary

1. **October was still growing; November is steady.** [Observed] The terminal averaged 63 buses a day on 1–18 Oct, 95 on 19 Oct – 6 Nov and 98 on 10–30 Nov. Recent days must count more than early October.
2. **Buses are very regular.**
   - [Observed] 71% of repeat visits come exactly **2 days** after the previous one; the next most common gap is **4 days** (one round trip skipped).
   - [Observed] A typical bus arrives within **10 minutes** of its own usual time. Only **4.5%** of visits are more than an hour late.
3. **The current rule** ("came 2 days ago, so expected today") is off by **14.1 buses a day** on average. [Backtest]
   - The total looks right by luck: the buses it wrongly expects roughly cancel out the buses it doesn't expect at all.
   - Per operator and per hour it is noticeably worse.
4. **A per-bus probability model is better on every view.** [Backtest] It is off by 12.5 buses a day in total, 4.2 a day on Flix instead of 7.6, and 3.7 buses per time slot instead of 4.8. Its probabilities are well calibrated: buses given 60–70% arrived 66% of the time.
5. **The biggest further gain is updating the prediction live during the night,** not a more complex daily model. Buses are punctual, so one that is 60 minutes past its usual time is very unlikely to come.
6. **Halts and holidays aren't recorded in a usable form.**
   - "Halt", "leave", "opposite route" and "tomorrow" are typed as free text under the reason "Other" (about 1,800 rows).
   - Diwali (7–9 Nov) is visible in the data but isn't marked anywhere.
   - Operator names have many duplicate spellings.

   These need small fixes before or alongside the model.

---

## 1. Today's system and where the data comes from

### 1.1 How Today's Expectancy works now [Observed in code]

- **Code:** `Terminal44Service.getMissedBusesForDays` (`twilight-fleetzen-backend/src/terminal44/terminal44.service.ts`), served by `GET /terminal44/missed-buses?days=N`. The page is `src/pages/public/terminal44/MissedBusesTab.tsx`.
- **The rule,** with D = today and N = 2, 4, 6, 8 or 10:
  - **Expected / arrived (green):** buses that came on D−2.
  - **Missed (red):** buses that came on D−4, D−6 … but not on the next even day.
  - Each bus appears once, placed by its most recent arrival among D−2, D−4, …, D−N−2. Odd days are ignored.
- **On each card:** usual time (first arrival on its last day), driver and phone, call count, today's reason and earlier reasons, and the bus remark.
- **What's missing:**
  - no probability for each bus;
  - no expected count per hour or per operator;
  - no allowance for holidays or recorded halts;
  - no trend;
  - no live update during the night.

### 1.2 Tables used

| Table | What it holds | Notes |
|---|---|---|
| `terminal_bus_bay_display` | One row per **check-in**. Key columns: `bus_number`, `scheduled_arrival` (actually the **check-in time**, not a timetable), `checkout_time`, `operator_id`, `route_id`, `service_id`, `driver_id`, `fleet_company_name`, `status` | 6,033 rows, 4 Sep – 30 Nov 2026 (5,230 bus-days in Oct–Nov, the window used here). Every row has status `departed`. There is **no timetable** and no "cancelled" or "no-show" status. |
| `terminal_missed_reasons` | One reason per bus per day (`bus_key`, `expected_day`, `reason_code`, `note`) | 4,636 rows from 7 Oct. |
| `terminal_call_logs` | "Call driver" clicks per trip per day | Not used in the analysis. |
| `terminal_operators` | Operator names | 187 rows, about 23 exact duplicates once case and spaces are ignored, plus near-duplicates. |
| `terminal_buses` | Seats, remarks, operator, fleet company | |
| `terminal_routes`, `terminal_services`, `terminal_fleet_companies` | Lookup lists | 68 routes, 166 services and 40 fleet names used in Oct–Nov. |

Conventions:
- **Day** = business day, 4:00 AM → 4:00 AM IST.
- **Bus** = bus number with spaces removed, upper case (as in Consistency).
- **Bus-day** = one bus on one day, counted once however many check-ins.

### 1.3 What doesn't exist [Observed]

- **No holiday calendar.**
- **No structured halt:** halts are free text under reason "Other".
- **No timetable:** "expected time" can only come from each bus's own history.
- **No record of a planned cancellation** apart from the reason note.

---

## 2. Historical analysis (actual numbers)

### 2.1 Daily volume [Observed]

Distinct buses per business day, 1 Oct – 30 Nov (Diwali 7–9 Nov shown separately):

| Period | Lowest – highest | Average | Notes |
|---|---|---|---|
| 1–18 Oct | 37 – 90 | 63 | Still growing (Flix went from 9 to 20 a day) |
| 19 Oct – 6 Nov | 70 – 113 | 95 | Steady |
| 7 / 8 / 9 Nov | 88 / **52** / 101 | | Diwali window (see 4.1) |
| 10–30 Nov | 77 – 121 | 98 | Steady |

**Finding:** even inside the Oct–Nov window, early October is the terminal still filling up. The model handles this by weighing recent days more (a day two weeks old counts half as much as yesterday), not by averaging the two months flat.

### 2.2 By operator [Observed]

Average buses a day in each Monday-start week (only the week's Oct–Nov days count). "w 26 Oct" = 26 Oct – 1 Nov.

| Operator | w 5 Oct | w 12 Oct | w 19 Oct | w 26 Oct | w 2 Nov* | w 9 Nov | w 16 Nov | w 23 Nov |
|---|---|---|---|---|---|---|---|---|
| FLIX BUS | 12.9 | 20.3 | 26.7 | **28.7** | 18.1 | 25.3 | 21.7 | 22.0 |
| KSRTC | 12.4 | 14.1 | 14.6 | 13.9 | 13.3 | 14.4 | 13.0 | 12.3 |
| IntrCity SmartBus | 11.1 | 11.4 | 11.1 | 10.7 | 9.4 | 10.6 | 9.3 | 10.4 |
| Zing Bus | 2.1 | 3.6 | 4.0 | 3.7 | 3.6 | 4.0 | 4.3 | 4.7 |
| TGSRTC | 1.4 | 2.1 | 3.0 | 3.1 | 3.7 | 5.4 | 3.7 | 5.1 |
| KSM TRAVELS | 3.7 | 4.0 | 4.1 | 3.6 | 3.4 | 4.1 | 3.4 | **2.3** |
| VRCR TRAVELS | 3.0 | 3.7 | 3.7 | 3.3 | 3.3 | 3.0 | 2.7 | **2.1** |

\*Diwali week.

Flix, KSRTC and IntrCity together make **53%** of all Oct–Nov bus-days.

**Chance a bus comes today if it came 2 days ago** (expected days 3 Oct – 30 Nov, Diwali left out):

| Operator | All | Regular buses* | One-off buses* | 3–18 Oct | 19 Oct–1 Nov | 2–15 Nov | 16–30 Nov |
|---|---|---|---|---|---|---|---|
| IntrCity SmartBus | 88% | 91% | 74% | 91% | 89% | 85% | 85% |
| Zing Bus | 84% | 84% | 81% | 84% | 81% | 83% | 85% |
| VRCR TRAVELS | 79% | 81% | 75% | 80% | 80% | 88% | **71%** |
| FLIX BUS | 77% | 79% | 74% | 77% | **88%** | **72%** | **69%** |
| KSRTC | 70% | **86%** | **37%** | 69% | 71% | 71% | 69% |
| others | 52% | 67% | 38% | 47% | 52% | 57% | 51% |
| KSM TRAVELS | 49% | 52% | 46% | 47% | 45% | 41% | 60% |
| TGSRTC | 38% | 54% | 30% | 29% | 27% | 51% | 40% |

\*Regular = it also came on D−4. One-off = it didn't.

**Findings:**
- **Steady and reliable:** IntrCity (85–91%), Zing (81–85%) and KSRTC's regular buses (86%).
- **Declining:**
  - Flix peaked at 88% in late October and fell to 69–72% in November, while its buses a day fell from 28.7 to about 22.
  - VRCR fell from 88% to 71% in the last fortnight, and from 3.7 to 2.1 buses a day.
  - KSM's volume fell to 2.3 a day in the last week, though its return rate rose.
- **Irregular:** TGSRTC (52 buses but only 210 bus-days, rate 38%), KSM (many 3-day gaps, see 2.3) and the long tail of small operators.
- **KSRTC is two kinds of bus.** Regular KSRTC buses come 86% of the time; one-off KSRTC buses come back 37%. Treating KSRTC as one group hides this.

### 2.3 How often a bus comes back [Observed]

Gap in days between two visits of the same bus (both visits in Oct–Nov):

| Operator | 1 day | 2 days | 3 days | 4 days | 5–7 | 8+ |
|---|---|---|---|---|---|---|
| FLIX BUS | 23 | **911** | 40 | 163 | 36 | 32 |
| KSRTC | 5 | **550** | 31 | 83 | 37 | 32 |
| IntrCity | 6 | **537** | 30 | 18 | 13 | 7 |
| KSM TRAVELS | 7 | 99 | **49** | 16 | 21 | 7 |
| TGSRTC | 4 | 75 | 2 | 19 | 21 | **40** |
| others | 23 | 801 | 86 | 208 | 95 | 87 |

**Findings:**
- **2 days is the norm** (71% of all repeat visits), so the current rule is a reasonable starting point.
- **4-day gaps are common** (Flix 13.5%). A bus that skipped one round trip often returns two days later, so "missed on D−2" doesn't mean "gone".
- **KSM runs partly on a 3-day cycle.** The even-days-only rule can never expect those buses.
- **Weekly buses exist.** Notes like "only thursday and sunday", "saturday" and "will come on saturday" (about 30 rows).

How regular buses are (1 Oct – 30 Nov, 61 days):

| Visit-days | Buses | Bus-days | Share of traffic |
|---|---|---|---|
| 1 (one visit) | 181 | 181 | 3% |
| 2–7 | 231 | 803 | 15% |
| 8–21 | 147 | 2,068 | 40% |
| 22+ | 84 | 2,176 | 42% |

So about 82% of traffic comes from buses with a real history, which can be predicted per bus. The rest (new and occasional buses) can only be predicted as a **count per operator**, not by bus number.

### 2.4 Time of arrival and hours [Observed]

Average check-ins per hour (1 Oct – 30 Nov, Diwali left out, 58 days):

| Hour (IST) | 7pm | 8pm | 9pm | 10pm | 11pm | 12am | 1am | other hours |
|---|---|---|---|---|---|---|---|---|
| All | 1.2 | 5.4 | 16.1 | **23.8** | 18.6 | 11.5 | 9.1 | < 0.5 |
| Flix | 0 | 1.7 | 4.9 | 5.6 | **6.8** | 1.5 | 1.3 | |
| KSRTC | 0 | 0.1 | 3.6 | **5.8** | 3.2 | 0.8 | 0 | |
| IntrCity | 0.2 | 0.8 | **4.2** | 3.8 | 0.8 | 0.7 | 0.3 | |

**Punctuality.** For regular buses (8+ visits in Oct–Nov), the typical gap from the bus's own usual time:

| Operator | Buses | Typical gap (median) | Least punctual 10% of buses | Buses within 30 min |
|---|---|---|---|---|
| FLIX BUS | 65 | 10 min | 16 min | 63 / 65 |
| IntrCity | 27 | 10 min | 13 min | 27 / 27 |
| KSRTC | 35 | 8 min | 13 min | 34 / 35 |
| others | 104 | 12 min | 33 min | 91 / 104 |

**Lateness** (buses with 6+ visits): 11.5% of visits are more than 30 minutes late, **4.5% more than 60 minutes**, and 2.7% more than 90 minutes.

**Findings:**
- **Each bus's own usual time is a reliable time prediction.** No timetable is needed.
- **Live update.** Once a bus is an hour past its usual time, its chance of still coming that night falls to a few percent. This is the strongest signal available.

### 2.5 Same total, different hours (Flix) [Observed]

| Day | Flix total | 7–9pm | 9pm | 10pm | 11pm | 12am+ |
|---|---|---|---|---|---|---|
| 27 Nov | 26 | 1 | 6 | 6 | 4 | **9** |
| 29 Nov | 26 | 1 | **11** | 6 | 6 | 2 |
| 3 Nov | 16 | 3 | 3 | 3 | 5 | 2 |
| 4 Nov | 16 | 1 | 3 | 2 | **8** | 2 |

A daily total alone can't show this. Predicting **each bus** (each with its own usual time) and adding them up by hour does capture it, because the hours follow from which buses are expected.

### 2.6 Day of week [Observed]

Average buses by weekday, 1 Oct – 30 Nov, Diwali left out (8–9 of each weekday; October's growth pulls every weekday's average down equally):

| | Mon | Tue | Wed | Thu | Fri | Sat | Sun |
|---|---|---|---|---|---|---|---|
| Average buses | 89.8 | **80.1** | 85.9 | 85.6 | 88.3 | 82.9 | 89.4 |
| Return rate | 73% | **57%** | 64% | 71% | 70% | 69% | 68% |

**Flix in November:** Tuesday and Wednesday totals were 16, 16, 24, 23, 11, 15, 8, 20, against 22–34 on other days.

**Finding:** the Tuesday/Wednesday dip is real for **Flix**. For the other operators, two months isn't enough data to trust a weekday pattern. In the backtest, a weekday factor for every operator made results **worse** (see 6.3).

---

## 3. Patterns and anomalies [Observed]

| # | Pattern | Evidence |
|---|---|---|
| P1 | Terminal still growing in early October; steady from about 19 Oct | 2.1 |
| P2 | 2-day cycle is the norm; 4-day gaps (one round trip skipped) common | 2.3 |
| P3 | Flix declining in November | 28.7 → about 22 buses a day; returns 88% → 69–72% |
| P4 | VRCR and KSM volume falling in the last 2 weeks | VRCR 3.7 → 2.1, KSM 4.1 → 2.3 buses a day |
| P5 | Flix dips on Tuesday and Wednesday | 2.6 |
| P6 | KSM partly on a 3-day cycle | 49 of its 199 gaps |
| P7 | Weekly buses (fixed weekdays) | Reason notes, about 30 rows |
| P8 | Regular vs one-off buses differ hugely within one operator | KSRTC 86% vs 37% |
| P9 | Sudden all-operator drops on single days | 3 Nov (77), 17 Nov (77), 19 Nov (77) |
| P10 | Buses very punctual | Median 8–12 min from usual time |

About P9: no reason in the data explains these three days. The reasons saved on them look like ordinary days. **[Assumption]** They may be weather, road or demand events; worth asking the ground team.

**Data anomalies:**
- **A1:** 187 operator rows with duplicates, e.g. "Vikram" / "Vikram travels", "MYTHRI" / "Mythri", "Haritha" / "HARITHA", "Geetha" / "GeethA", "APSRTC" / "APSTRC", "7 hills" / "Sevenhills", "Intercity" / "IntrCity SmartBus". 13 buses appear under more than one operator.
- **A2:** `fleet_company_name` blank on **51%** of Oct–Nov check-ins, so fleet-level analysis isn't reliable yet.
- **A3:** 33 bus-days with the same bus checked in twice. These are harmless: every count here uses distinct buses.
- **A4:** reasons missing or very few on **11, 13, 14 and 19 Nov** (7, 11, 7 and 0 rows, against 70–130 on normal days). These are missing data, not "no misses".
- **A5:** service is empty on 6.7% of Oct–Nov check-ins. Routes are always filled (68 routes).

---

## 4. Holidays and halts

### 4.1 Mass holiday: Diwali window [Observed]

Share of expected buses (came 2 days before) that came:

| Day | Expected | Came | Rate |
|---|---|---|---|
| 5 Nov | 77 | 60 | 78% |
| 6 Nov | 90 | 72 | 80% |
| **7 Nov** | 111 | 57 | **51%** |
| **8 Nov** | 113 | 31 | **27%** |
| **9 Nov** | 88 | 30 | **34%** |
| 10 Nov | 52 | 37 | 71% |
| 11 Nov | 101 | 67 | 66% |

**[Assumption]** 8 Nov 2026 is Diwali; the effect spans **7–9 Nov**. Please confirm.

**Knock-on effect [Backtest]:**
- On 10 Nov the current rule expected only **52** buses, because few came on 8 Nov. **121** came.
- After a holiday, "came 2 days ago" is the wrong base. A holiday must be **skipped** when looking back, so a bus due on a holiday becomes due again 2 days later.

**Rule for the model:**
- **Holiday days** are left out of every rate and average.
- **Buses due on a holiday** are carried forward to the next due day.
- **On a holiday itself,** a separate "holiday level" is shown (about 30–50% of normal, from this one example; low confidence).

### 4.2 Individual halts and other recorded reasons [Observed]

What the ground team records (4,636 reasons since 7 Oct):

| Reason code | Rows | Notes |
|---|---|---|
| other | 1,825 | Free text. Main notes: "will come" 209, "opp" 202, "leave" 168, "tomorrow" 102, "hault" 71, "halt" 63, "in opp route" 62, "opp route" 31, "driver is on leave" 14, "saturday" / "sunday" … |
| not_reachable | 971 | |
| driver_coming | 940 | Only from 28 Oct |
| not_lifting_calls | 778 | Only from 28 Oct |
| route_changed | 101 | |
| cancelled | 15 | |
| other_place / financial_mismatch / running_late | 6 | |

**What happened after each kind of reason** (reasons 7 Oct – 23 Nov, so every bus has 7 days to show up; "came" = checked in on that day):

| Kind (from code + note) | Rows | Came same day | Came within 7 days | Meaning |
|---|---|---|---|---|
| Coming / "will come by 10.30" | 1,440 | **69%** | 88% | Reliable "it's coming" signal |
| No contact (not reachable / not lifting) | 1,515 | 48% | 80% | Weak signal, near the base rate |
| Weekly day ("saturday", "sunday") | 58 | 43% | 81% | |
| "Tomorrow" | 156 | 42% | 80% | |
| Driver leave | 204 | 38% | 74% | Often another driver brings the bus |
| Opposite route ("opp") | 267 | 33% | 76% | Bus on the other leg; usually returns |
| Route changed / cancelled | 103 | 26% | **41%** | Often a lasting change |
| **Halt** ("halt"/"hault") | 126 | **9%** | 74% | Real "not coming today" |

**Classification for the model:**

| Class | How identified | Effect on today's prediction | Effect on history |
|---|---|---|---|
| **Recorded halt** | Halt note (later: its own code) | Bus chance → about 9%; reason shown | That day is **not counted against** the bus's reliability |
| **Driver leave / opposite route** | Note | Lower chance (about 35–40%) | Counted, but softened |
| **Coming** | `driver_coming` or "will come …" | Chance raised (about 70%) and expected time from the note | Counted normally |
| **Route changed / cancelled** | Code | Low chance today; if repeated, the bus is marked "probably moved" | After 2+ such days, its old record stops counting |
| **Actual miss** | Expected, no check-in, no halt/leave reason | Counts as a miss | Counts as a miss |
| **Missing data** | Day with almost no reasons (A4), or the terminal clearly not recording | Reasons simply absent | Day not used to judge reasons |

Days with halts are **not** dropped wholesale. Only the halted **bus-day** is left out, as the brief asks.

---

## 5. Test cases (from real days)

All are checked by a **backtest**: run the model for the day using only data before it, then compare with what actually checked in.

| # | Case | Real example (input) | Expected behaviour | How validated |
|---|---|---|---|---|
| 1 | Normal day | 23 Nov: 109 buses | Total within ±10% | Total error; per-operator and per-slot error; calibration |
| 2 | Mass holiday | 7–9 Nov (Diwali) | Marked holiday: shown as "holiday level", low confidence, not used in rates | Excluding 7–9 Nov must not change normal-day accuracy; 10 Nov must not drop like the current rule (52 expected vs 121) |
| 3 | Individual halt | A bus with "halt" on day D (126 such rows to 23 Nov) | Bus chance ≈ 9% that day; its reliability not reduced | The bus's rate before vs after the halt day: unchanged |
| 4 | Consistently high operator | IntrCity (85–91%), Zing (81–85%) | High bus chances, narrow range, "high confidence" | Calibration in the 80–90% band (backtest: 85% predicted → 80% actual) |
| 5 | Declining operator | Flix, Nov (88% → 69–72%); VRCR last 2 weeks (88% → 71%) | Prediction follows the decline within about a week; "declining" flag shown | Flix daily error (backtest 5.3, or 4.2 with weekday factor, vs 7.6 today); trend flag fires on Flix and VRCR, not on IntrCity |
| 6 | Same total, different hours | Flix 27 Nov vs 29 Nov (26 each) | Slot predictions differ, because they're built from each bus's own time | Per-slot error (backtest 3.7 vs 4.8 today) |
| 7 | Slot with recurring misses | 10–11pm, where Flix and KSRTC misses gather | Slot shown with its own expected vs actual and miss rate | Per-slot miss rate over 4 weeks; misses in that slot not spread into others |
| 8 | Sudden drop | 17 Nov (77 vs about 100 expected), 19 Nov (77) | Morning forecast can't know. **Live** update lowers the forecast during the night as buses don't show | Live forecast at 10pm and 11pm vs actual (to build; see 6.4) |
| 9 | Too little history | New bus or new operator (e.g. Go tour & travels from 26 Oct, APSRTC from 2 Nov) | Uses the operator's rate or the overall new-bus rate, marked "low confidence"; not listed by bus number if seen only once | Calibration for buses with fewer than 3 visits |
| 10 | Missing / wrong records | Days with no reasons (11, 13, 14, 19 Nov); duplicate operator names; 33 double check-ins | No-reason days aren't treated as "no misses"; duplicate operators merged; double check-ins count once | Merging operators doesn't change totals; per-operator error on merged names |

---

## 6. Recommended model

### 6.1 Options considered

| Approach | Verdict |
|---|---|
| Plain average of past days | ✗ The terminal is growing, so it lags badly; no per-bus or per-hour answer |
| Today's rule (came on D−2) | Baseline. Total roughly right but noisy; no probabilities; breaks after holidays; misses 3-day and weekly buses |
| D−2 list × operator rate | ✗ Tested: off by 34 a day. It ignores buses returning after a skipped trip |
| **Per-bus probability by days since last visit, adjusted for the bus's own record, plus a count of new buses per operator** | **Recommended.** Best in the backtest, calibrated, explains itself |
| The same + weekday factor for every operator | ✗ Tested: worse (16.3). 8–9 weeks per weekday, half of them growth weeks, is too little |
| Machine-learning model (e.g. gradient boosting) | Not yet. Two months of data (about 5k bus-days, early October still growing) isn't enough, and it's harder to explain. Revisit after 3–4 more months |

### 6.2 The model in plain words

For **today**, for every bus seen in the last 14 days:

1. **Days since its last visit (k).** Holidays are skipped when counting back.
2. **Operator base rate for that gap:** of the operator's buses last seen k days earlier, how many came. Recent days weigh more: a day 14 days ago counts half as much as yesterday. Only the last 6 weeks are used (never before 1 Oct), and holidays and halted bus-days are left out.
3. **The bus's own record:** on its own "due" days (2 days after each visit), how often did it come? This uses the same recency weighting. It's blended with the operator base rate, the base rate counting as about 4 days of evidence. A bus with little history leans on its operator; a bus with a long record leans on itself.
4. **Weekday factor for Flix only** (Tuesday/Wednesday dip), applied at 70% strength. Other operators get none until there's more data.
5. **Today's reasons:** halt → about 9%; coming → about 70% (at the time given in the note); opposite route / leave → about 35–40%.
6. **Expected time** = median of the bus's last 10 arrivals.

Then:
- **New buses:** each operator's recent daily average of buses not seen in 14 days, with the same recency weighting. These are counted in the totals and hourly figures but not listed by bus number.
- **Totals:**
  - expected buses = sum of all chances + new buses;
  - per operator = sum within the operator;
  - per hour = sum by each bus's expected hour (new buses spread by the operator's usual hours).
- **Range:** each bus is a yes/no with chance p, so the day's range is about ±2 × √(Σ p(1−p)). For about 100 buses this is about ±8.
- **Confidence per bus:**
  - **High:** 8+ due-days in its record.
  - **Medium:** 3–7.
  - **Low:** fewer than 3, or only the operator base rate.
- **Likely missed:** expected buses with a chance below 40%, or a live chance below 15% once past their time. Each is shown with its main reason.
- **Reasons shown for big changes** (generated from the numbers, not typed by hand):
  - operator rate down more than 10 points in 2 weeks → "Flix: 69% this fortnight vs 88% before";
  - bus missed its last 2 due-days → "Missed last 2 trips";
  - holiday → "Holiday";
  - route changed twice → "Route changed (2×)".

### 6.3 Backtest results [Backtest]

Test days: 26 days (2–30 Nov, leaving out 7–9 Nov). Each was predicted with only October–November data from before that day.

| Model | Error per day, total (average) | % error | Bias |
|---|---|---|---|
| Today's rule (came D−2) | 14.1 | 14.4% | −1.7 |
| D−2 list × operator rate | 34.3 | 33.6% | −34.3 |
| Probability model | 12.6 | 13.6% | +4.2 |
| Probability model, weekday factor for every operator | 16.3 | 16.6% | +2.4 |
| **Probability model + Flix weekday factor (recommended)** | **12.5** | **13.4%** | +4.1 |

Average daily error per operator:

| Operator | Today's rule | Probability model |
|---|---|---|
| FLIX BUS | 7.6 | 5.3 (4.2 with weekday factor) |
| KSRTC | 2.2 | 1.8 |
| KSM | 1.8 | 1.2 |
| TGSRTC | 1.9 | 1.7 |
| others | 6.2 | 5.6 |
| IntrCity / Zing / VRCR | 1.5 / 1.1 / 0.7 | 1.5 / 1.1 / 0.7 |

**Per time slot:** off by 4.8 buses per slot (today's rule) vs **3.7** (model). Slots: before 9pm, 9–10pm, 10–11pm, 11pm–12am, 12am+.

**Per-bus calibration** (9,968 bus-days): predicted → actual

| Predicted | 0–10% | 10–20% | 20–30% | 30–40% | 40–50% | 50–60% | 60–70% | 70–80% | 80–90% | 90–100% |
|---|---|---|---|---|---|---|---|---|---|---|
| Actual | 4% | 13% | 27% | 34% | 41% | 47% | 66% | 70% | 80% | 85% |

Good up to about 70%. The top bands are slightly over-confident; a final calibration step would fix that.

**Honest limits:**
- **Where the model failed:**
  - The model's morning forecast overshoots sudden-drop days: 17 Nov predicted 111 vs 77 actual, and 19 Nov 103 vs 77.
  - The day after Diwali (10 Nov): 84 vs 121. This is still much better than today's rule (52), but not right.
- **Small improvement on the daily total** (12.5 vs 14.1). The real gains are per operator, per hour, per bus, and with the live update below.
- **Leaving out September changed very little** (today's rule 14.7 → 14.1, model 12.9 → 12.5), because the model already weighs recent weeks most.
- **Holiday logic** for "skip the holiday when counting back" was tried in a simple form and misfired on 10 Nov. It needs proper testing (test case 2) before use.

### 6.4 Live update during the night (recommended; to build and test)

Buses are punctual (2.4), so the chance can be updated on every page refresh:
- **Arrived:** chance = 100%.
- **Not arrived, still before its usual time:** chance unchanged.
- **Usual time + 30 / 60 / 90 minutes passed:** chance multiplied by the share of that bus's operator that still arrives that late (overall 11.5% / 4.5% / 2.7% of visits; measured per operator when built).

The total then becomes "**already arrived + still expected**", which tightens as the night goes on. This is the most likely fix for sudden-drop days (P9), and it can be backtested before launch: forecast at 9pm, 10pm and 11pm vs the final count.

**[Assumption]** It should cut the evening error well below the morning figure. It isn't measured yet; it's the first thing to measure in the build.

---

## 7. Proposed screen and graphs

**Top: Tonight**
- **Cards:**
  - **Expected tonight:** e.g. "98 (90–106)".
  - **Arrived so far:** live.
  - **Still expected:** live, updates every refresh.
  - **Likely missed:** with confidence.
- **Hourly chart:** expected per hour (bars with a range) and arrived so far (filled). Answers "where are we short right now?".

**Middle: By operator**
- **Table:** operator, expected (range), arrived, still expected, likely missed, trend arrow (▲ ▼ –), "Declining" / "Irregular" tag.
- **Click an operator:** its buses, sorted by expected time, each with:
  - its chance (colour bar);
  - usual time;
  - status (arrived / waiting / late / likely missed);
  - reason chips (halt, coming 10:30, opp route).

  The Call and Reason buttons stay as today.

**Bottom: Trends** (collapsed by default)
1. **Expected vs actual per day:** last 30 days, a line for each, holidays shaded. Builds trust in the model.
2. **Operator trend:** weekly return rate per operator (small multiples). Shows Flix and VRCR declining at a glance.
3. **Misses by slot × day:** a heatmap of misses per hour per day. Shows recurring slot misses.
4. **Operator consistency:** each operator as a dot, with average return rate across and week-to-week variation up. Steady operators sit top-left, irregular ones bottom-right.
5. **Chance distribution:** histogram of tonight's bus chances, so the shape is clear (most buses either near-certain or unlikely).

The current "D−2 / Missed D−4 …" sets would be replaced by chance-based sorting. "Last arrived" and "missed count" stay on each bus.

---

## 8. Build plan (after approval)

**Data fixes first** (small; SQL files for you to run):
1. **Reason codes:** add `halt`, `driver_leave`, `opposite_route`, `coming_tomorrow` and `weekly_schedule`. Back-fill the ~1,800 "Other" rows by their notes (the matching used in 4.2), in a reviewed SQL file.
2. **Holiday table** `terminal_holidays (day, name, kind)` in the Terminal44 database, with 7–9 Nov 2026, plus a small admin form or SQL to add holidays.
3. **Operator merge list:** a mapping of duplicate operator names to one canonical operator (you approve the list), used by the model. Optionally clean `terminal_operators` later.
4. **Fill `fleet_company_name`** from `terminal_buses.fleet_company_id` going forward. It isn't needed for the first model.

**Model:**
- `Terminal44ExpectancyService` (new, `T44_DB` connection):
  - **Nightly run** (about 5 AM, after the business day closes) computes each bus's base chance, expected time and confidence. It writes them to `terminal_expectancy_daily (day, bus_key, operator, p_base, expected_min, confidence, reasons jsonb)` plus operator new-bus counts.
  - **The page request** adds the live part (arrivals so far, lateness, today's reasons) on the fly. It's cheap: about 200 rows.
- **Backtest command** `scripts/t44-expectancy-backtest.ts`. It reruns section 6.3 and the 10 test cases, and must pass before each change to the model.
- **Endpoints:**
  - `GET /terminal44/expectancy/today`: cards, hours, operators, buses.
  - `GET /terminal44/expectancy/trends?from&to`: graphs.

  Both use the existing `terminal44.daily_expectancy` permission.
- **Frontend:** rebuild `MissedBusesTab.tsx` as described in section 7, keeping Call / Reason / CSV.

**Order of work:**
1. Data fixes.
2. Backtest script.
3. Nightly model + endpoint.
4. Live update, backtested at 9, 10 and 11pm.
5. Screen.
6. Trends.

Each step is checked against the test cases in section 5.

---

## 9. Open questions for you

1. **Diwali 7–9 Nov:** please confirm. Are there other holidays (local festivals, strikes) in October or November that we should mark?
2. **Sudden drops** on 3, 17 and 19 Nov: does the ground team know a cause (rain, road, an operator cancelling a batch)?
3. **Back-fill:** OK to back-fill the old "Other" notes into the new reason codes?
4. **Operator merges:** should I prepare a merge list for you to approve (e.g. "Intercity" → "IntrCity SmartBus")?
5. **Weekly buses:** should the ground team be able to mark a bus as "runs only on Thu/Sun", or should the model learn it on its own (it needs about 4 weeks per bus)?

---

## Appendix: how the numbers were produced

- Every query ran read-only (`BEGIN READ ONLY … ROLLBACK`) on the Terminal44 database. Nothing was written.
- **Day** = `((scheduled_arrival at IST) − 4h)::date`. **Bus** = `upper(bus_number)` without spaces.
- **Window:** every figure uses 1 Oct – 30 Nov 2026 only; September is left out.
- Backtest: a scratch script (not in the repo). It predicts each test day using only earlier October–November days, with a 14-day recency half-life, a 42-day lookback, a bus-record prior of 4 due-days and 7–9 Nov as holidays. It can be turned into `scripts/t44-expectancy-backtest.ts` in the build.
