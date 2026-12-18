/*
 * Occupancy vs ASP vs revenue — analysis + forecast. Reads occ_data.json (1-data.ts), writes facts.json.
 *
 * Revenue model, per business day:
 *   revenue = daytime(weekday)                          7 AM-7 PM counter sales, no bus data
 *           + Σ night slots  buses(slot,weekday) × revenue-per-bus(slot)
 *           + T44 Lite(weekday)                         second counter, recorded from 1 Nov
 * Each component's level = average of the last 28 days, shaped by its weekday pattern.
 * Trend scenario: half of December's change vs November, capped at ±5% a month, compounding.
 *
 * Occupancy layer (10 Dec onward, the only days the Redbus table has):
 *   passengers at T44 = Σ seats sold of stopped buses (unmatched stops get that slot-night's average)
 *   revenue per passenger = slot revenue / passengers
 */
const fs = require('fs');
const path = require('path');
const d = require('./occ_data.json');
// Redbus occupancy before the T44 table started (10 Dec): from the WhatsApp CSVs (1b-csv.js). The table wins on days both have.
{
  const dbDays = new Set(d.occ.map((o) => o.day));
  const csv = fs.existsSync(path.join(__dirname, 'occ_csv.json')) ? require('./occ_csv.json') : [];
  d.occ = [...csv.filter((o) => !dbDays.has(o.day)), ...d.occ].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

const NIGHT = ['7-8 PM', '8-9 PM', '9-10 PM', '10-11 PM', '11-12 AM', 'After 12 AM'];
const DAYSLOTS = ['7 AM-12 PM', '12 PM-4 PM', '4 PM-7 PM'];
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const wdOf = (day) => (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const r0 = (x) => Math.round(x);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const avg = (a) => (a.length ? sum(a) / a.length : 0);
const slotOfMin = (m) => (m < 19 * 60 ? null : m < 20 * 60 ? '7-8 PM' : m < 21 * 60 ? '8-9 PM' : m < 22 * 60 ? '9-10 PM' : m < 23 * 60 ? '10-11 PM' : m < 24 * 60 ? '11-12 AM' : 'After 12 AM');

// ---------- daily table ----------
const days = d.sales.map((x) => {
  const by = Object.fromEntries(x.slots.map((s) => [s.label, s]));
  const row = { day: x.day, wd: wdOf(x.day), slots: {} };
  for (const l of [...DAYSLOTS, ...NIGHT]) {
    const s = by[l] || {};
    row.slots[l] = { rev: s.amount || 0, lite: s.lite_amount || 0, buses: s.buses ?? null };
  }
  // October's separate Tea/Coffee/Juice line is part of Sivapurna's After-12 sales (from Nov it is inside that slot).
  const tcj = by['Tea/Coffee/Juice'];
  if (tcj) row.slots['After 12 AM'].rev += tcj.amount || 0;
  row.dayRev = sum(DAYSLOTS.map((l) => row.slots[l].rev));
  row.nightRev = sum(NIGHT.map((l) => row.slots[l].rev));
  row.buses = sum(NIGHT.map((l) => row.slots[l].buses || 0));
  row.lite = sum([...DAYSLOTS, ...NIGHT].map((l) => row.slots[l].lite));
  row.main = row.dayRev + row.nightRev;
  row.total = row.main + row.lite;
  return row;
});
const LAST = days[days.length - 1].day;
const LITE_FROM = '2026-11-01';

// ---------- model fitted on a window ----------
function fit(win) {
  const liteWin = win.filter((r) => r.day >= LITE_FROM);
  const m = { slots: {}, day: {}, lite: {} };
  // weekday factor of a series = avg on that weekday / overall avg (falls back to 1)
  const wdFactors = (rows, f) => {
    const all = avg(rows.map(f)) || 1;
    return WD.map((_, w) => { const a = rows.filter((r) => r.wd === w).map(f); return a.length ? avg(a) / all : 1; });
  };
  m.dayLevel = avg(win.map((r) => r.dayRev));
  m.dayWd = wdFactors(win, (r) => r.dayRev);
  m.liteLevel = liteWin.length ? avg(liteWin.map((r) => r.lite)) : 0;
  m.liteWd = liteWin.length ? wdFactors(liteWin, (r) => r.lite) : WD.map(() => 1);
  for (const l of NIGHT) {
    const buses = win.map((r) => r.slots[l].buses || 0);
    const rev = win.map((r) => r.slots[l].rev);
    m.slots[l] = {
      busLevel: avg(buses),
      busWd: wdFactors(win, (r) => r.slots[l].buses || 0),
      rpb: sum(buses) ? sum(rev) / sum(buses) : 0, // ratio of sums
      // 7-8 PM and other slots can have sales with 0 buses (walk-ins): keep that part separately
      noBusRev: avg(win.filter((r) => !(r.slots[l].buses > 0)).map((r) => r.slots[l].rev)) || 0,
      noBusShare: win.filter((r) => !(r.slots[l].buses > 0)).length / win.length,
    };
  }
  return m;
}
function predictDay(m, day, mult = { buses: 1, rpb: 1, day: 1, lite: 1 }) {
  const w = wdOf(day);
  const slots = {};
  let night = 0, buses = 0;
  for (const l of NIGHT) {
    const s = m.slots[l];
    const b = s.busLevel * s.busWd[w] * mult.buses;
    const rev = b * s.rpb * mult.rpb + s.noBusShare * s.noBusRev;
    slots[l] = { buses: b, rev };
    night += rev; buses += b;
  }
  const dayRev = m.dayLevel * m.dayWd[w] * mult.day;
  const lite = day >= LITE_FROM ? m.liteLevel * m.liteWd[w] * mult.lite : 0;
  return { day, wd: w, slots, night, buses, dayRev, lite, main: dayRev + night, total: dayRev + night + lite };
}

// ---------- backtest: each week from 2 Nov, model fitted on the 28 days before it ----------
const backtest = [];
for (let start = '2026-11-02'; addDays(start, 6) <= LAST; start = addDays(start, 7)) {
  const win = days.filter((r) => r.day < start && r.day >= addDays(start, -28));
  const wk = days.filter((r) => r.day >= start && r.day <= addDays(start, 6));
  const m = fit(win);
  const pred = sum(wk.map((r) => predictDay(m, r.day).main));
  const act = sum(wk.map((r) => r.main));
  const predB = sum(wk.map((r) => predictDay(m, r.day).buses));
  const actB = sum(wk.map((r) => r.buses));
  backtest.push({ week: start, actual: r0(act), predicted: r0(pred), errPct: +(((pred - act) / act) * 100).toFixed(1), actBuses: actB, predBuses: r0(predB) });
}
const mape = avg(backtest.map((b) => Math.abs(b.errPct)));
// daily error too (for the band on a single day)
const dailyErr = [];
for (const b of backtest) {
  const win = days.filter((r) => r.day < b.week && r.day >= addDays(b.week, -28));
  const m = fit(win);
  for (const r of days.filter((x) => x.day >= b.week && x.day <= addDays(b.week, 6))) dailyErr.push(Math.abs(predictDay(m, r.day).main - r.main) / r.main);
}

// ---------- monthly actuals ----------
const monthKey = (day) => day.slice(0, 7);
const months = {};
for (const r of days) {
  const k = monthKey(r.day);
  months[k] ??= { month: k, days: 0, main: 0, lite: 0, total: 0, buses: 0, nightRev: 0, dayRev: 0 };
  const m = months[k];
  m.days++; m.main += r.main; m.lite += r.lite; m.total += r.total; m.buses += r.buses; m.nightRev += r.nightRev; m.dayRev += r.dayRev;
}
const monthly = Object.values(months).map((m) => ({
  ...m, mainPerDay: r0(m.main / m.days), litePerDay: r0(m.lite / m.days), totalPerDay: r0(m.total / m.days),
  busesPerDay: +(m.buses / m.days).toFixed(1), rpb: r0(m.nightRev / m.buses), dayPerDay: r0(m.dayRev / m.days),
}));

// ---------- forecast ----------
const win28 = days.filter((r) => r.day > addDays(LAST, -28));
const model = fit(win28);
// trend: Dec-to-date vs Nov per-day, for buses, rpb, daytime, lite; carried forward at half strength per month
const nov = days.filter((r) => monthKey(r.day) === '2026-11'), dec = days.filter((r) => monthKey(r.day) === '2026-12');
const per = (rows, f) => avg(rows.map(f));
const g = {
  buses: per(dec, (r) => r.buses) / per(nov, (r) => r.buses),
  rpb: (sum(dec.map((r) => r.nightRev)) / sum(dec.map((r) => r.buses))) / (sum(nov.map((r) => r.nightRev)) / sum(nov.map((r) => r.buses))),
  day: per(dec, (r) => r.dayRev) / per(nov, (r) => r.dayRev),
  lite: per(dec, (r) => r.lite) / per(nov, (r) => r.lite),
};
// half of December's change vs November, capped at ±5% per month (a 2-month history can't carry more)
const CAP = 0.05;
const half = Object.fromEntries(Object.entries(g).map(([k, v]) => [k, 1 + Math.max(-CAP, Math.min(CAP, (v - 1) / 2))]));
// months ahead are counted from the 28-day window's middle (~early Dec)
const horizon = ['2026-12', '2027-01', '2027-02', '2027-03'];
const monthsAhead = { '2026-12': 0.5, '2027-01': 1, '2027-02': 2, '2027-03': 3 };
const band = mape / 100; // weekly backtest error as the ± band, widened per month ahead below
const forecast = horizon.map((mk) => {
  const [y, mo] = mk.split('-').map(Number);
  const nDays = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const all = Array.from({ length: nDays }, (_, i) => `${mk}-${String(i + 1).padStart(2, '0')}`);
  const future = all.filter((x) => x > LAST);
  const k = monthsAhead[mk];
  const mult = Object.fromEntries(Object.entries(half).map(([n, v]) => [n, Math.pow(v, k)]));
  const flat = future.map((x) => predictDay(model, x));
  const trend = future.map((x) => predictDay(model, x, mult));
  const actualSoFar = days.filter((r) => monthKey(r.day) === mk);
  const add = (rows, f) => sum(rows.map(f));
  const w = band * (1 + 0.5 * k); // wider the further out
  const flatTotal = add(actualSoFar, (r) => r.total) + add(flat, (r) => r.total);
  const trendTotal = add(actualSoFar, (r) => r.total) + add(trend, (r) => r.total);
  const slotFlat = Object.fromEntries(NIGHT.map((l) => [l, { buses: r0(add(flat, (p) => p.slots[l].buses) / Math.max(1, flat.length) * 10) / 10, rev: r0(add(flat, (p) => p.slots[l].rev) / Math.max(1, flat.length)) }]));
  return {
    month: mk, days: nDays, actualDays: actualSoFar.length, forecastDays: future.length,
    actualSoFar: r0(add(actualSoFar, (r) => r.total)),
    flat: { total: r0(flatTotal), perDay: r0(flatTotal / nDays), main: r0(add(actualSoFar, (r) => r.main) + add(flat, (r) => r.main)), lite: r0(add(actualSoFar, (r) => r.lite) + add(flat, (r) => r.lite)), busesPerDay: +((add(actualSoFar, (r) => r.buses) + add(flat, (r) => r.buses)) / nDays).toFixed(1) },
    trend: { total: r0(trendTotal), perDay: r0(trendTotal / nDays), busesPerDay: +((add(actualSoFar, (r) => r.buses) + add(trend, (r) => r.buses)) / nDays).toFixed(1) },
    low: r0(Math.min(flatTotal, trendTotal) * (1 - w)), high: r0(Math.max(flatTotal, trendTotal) * (1 + w)),
    slotPerDay: slotFlat,
  };
});

// ---------- slot table (whole period + last 28 days), weekday table ----------
const slotStats = (rows) => NIGHT.map((l) => {
  const b = sum(rows.map((r) => r.slots[l].buses || 0)), rev = sum(rows.map((r) => r.slots[l].rev)), lite = sum(rows.map((r) => r.slots[l].lite));
  return { slot: l, busesPerDay: +(b / rows.length).toFixed(1), revPerDay: r0(rev / rows.length), rpb: b ? r0(rev / b) : 0, litePerDay: r0(lite / rows.length) };
});
const daySlotStats = (rows) => DAYSLOTS.map((l) => ({ slot: l, revPerDay: r0(avg(rows.map((r) => r.slots[l].rev))), litePerDay: r0(avg(rows.map((r) => r.slots[l].lite))) }));
const weekday = WD.map((name, w) => {
  const rows = win28.filter((r) => r.wd === w);
  return { wd: name, n: rows.length, total: r0(avg(rows.map((r) => r.total))), main: r0(avg(rows.map((r) => r.main))), buses: +avg(rows.map((r) => r.buses)).toFixed(1), rpb: r0(sum(rows.map((r) => r.nightRev)) / Math.max(1, sum(rows.map((r) => r.buses)))), dayRev: r0(avg(rows.map((r) => r.dayRev))) };
});
// slot × month rev per bus (granular trend)
const slotMonth = NIGHT.map((l) => ({ slot: l, ...Object.fromEntries(Object.keys(months).map((mk) => {
  const rows = days.filter((r) => monthKey(r.day) === mk);
  const b = sum(rows.map((r) => r.slots[l].buses || 0)), rev = sum(rows.map((r) => r.slots[l].rev));
  return [mk, { buses: +(b / rows.length).toFixed(1), rpb: b ? r0(rev / b) : 0 }];
})) }));

// ---------- occupancy layer ----------
const vis = new Map(d.visits.map((v) => [v.bus + '|' + v.day, v]));
const occDays = [...new Set(d.occ.map((o) => o.day))].sort();
const occByKey = new Map(d.occ.map((o) => [o.bus + '|' + o.day, o]));
const slotNights = []; // one row per (day, slot)
const busRows = [];
for (const day of occDays) {
  const stops = d.visits.filter((v) => v.day === day && slotOfMin(v.min));
  const sales = days.find((r) => r.day === day);
  for (const l of NIGHT) {
    const st = stops.filter((v) => slotOfMin(v.min) === l);
    const known = st.map((v) => occByKey.get(v.bus + '|' + day)).filter(Boolean);
    for (const o of known) busRows.push({ day, slot: l, op: o.operator, route: o.route, sold: o.seats_sold, seats: o.total_seats, asp: o.asp });
    const soldKnown = sum(known.map((o) => o.seats_sold));
    const meanSold = known.length ? soldKnown / known.length : null;
    slotNights.push({
      day, slot: l, stops: st.length, known: known.length,
      occ: known.length ? sum(known.map((o) => o.seats_sold)) / sum(known.map((o) => o.total_seats)) : null,
      asp: known.length ? sum(known.map((o) => (o.asp || 0) * o.seats_sold)) / Math.max(1, sum(known.filter((o) => o.asp).map((o) => o.seats_sold))) : null,
      meanSold,
      rev: sales ? sales.slots[l].rev : 0,
      reportedBuses: sales ? sales.slots[l].buses : null,
    });
  }
}
// overall average seats sold per known bus, used when a slot-night has stops but none known
const globalMeanSold = avg(busRows.map((b) => b.sold));
for (const s of slotNights) {
  s.pax = s.stops * (s.meanSold ?? globalMeanSold);
  s.revPerPax = s.pax ? s.rev / s.pax : null;
  s.rpb = s.stops ? s.rev / s.stops : null;
}
const occDaily = occDays.map((day) => {
  const sn = slotNights.filter((s) => s.day === day);
  const br = busRows.filter((b) => b.day === day);
  const rev = sum(sn.map((s) => s.rev)), pax = sum(sn.map((s) => s.pax)), stops = sum(sn.map((s) => s.stops));
  return {
    day, wd: WD[wdOf(day)], stops, known: br.length,
    occ: +(sum(br.map((b) => b.sold)) / sum(br.map((b) => b.seats)) * 100).toFixed(1),
    asp: r0(sum(br.map((b) => (b.asp || 0) * b.sold)) / Math.max(1, sum(br.filter((b) => b.asp).map((b) => b.sold)))),
    paxPerBus: +(pax / Math.max(1, stops)).toFixed(1), pax: r0(pax), nightRev: r0(rev), rpb: r0(rev / Math.max(1, stops)), revPerPax: r0(rev / Math.max(1, pax)),
  };
});
const occSlot = NIGHT.map((l) => {
  const sn = slotNights.filter((s) => s.slot === l), br = busRows.filter((b) => b.slot === l);
  const pax = sum(sn.map((s) => s.pax)), rev = sum(sn.map((s) => s.rev)), stops = sum(sn.map((s) => s.stops));
  return {
    slot: l, stopsPerNight: +(stops / occDays.length).toFixed(1), knownShare: stops ? +(br.length / stops * 100).toFixed(0) : 0,
    occ: br.length ? +(sum(br.map((b) => b.sold)) / sum(br.map((b) => b.seats)) * 100).toFixed(1) : null,
    asp: br.length ? r0(sum(br.map((b) => (b.asp || 0) * b.sold)) / Math.max(1, sum(br.filter((b) => b.asp).map((b) => b.sold)))) : null,
    paxPerBus: stops ? +(pax / stops).toFixed(1) : null, rpb: stops ? r0(rev / stops) : null, revPerPax: pax ? r0(rev / pax) : null,
  };
});
// operator view (who brings full buses / pricier tickets)
const opAgg = {};
for (const b of busRows) {
  const k = b.op || '?';
  opAgg[k] ??= { op: k, stops: 0, sold: 0, seats: 0, aspW: 0, aspN: 0 };
  const o = opAgg[k];
  o.stops++; o.sold += b.sold; o.seats += b.seats; if (b.asp) { o.aspW += b.asp * b.sold; o.aspN += b.sold; }
}
const occOps = Object.values(opAgg).filter((o) => o.stops >= 5).map((o) => ({ op: o.op, stops: o.stops, occ: +(o.sold / o.seats * 100).toFixed(1), seats: +(o.seats / o.stops).toFixed(1), pax: +(o.sold / o.stops).toFixed(1), asp: o.aspN ? r0(o.aspW / o.aspN) : null })).sort((a, b) => b.stops - a.stops);

// correlations at slot-night level (only slot-nights with ≥2 known buses)
const corr = (xs, ys) => {
  const mx = avg(xs), my = avg(ys);
  const c = sum(xs.map((x, i) => (x - mx) * (ys[i] - my)));
  const vx = Math.sqrt(sum(xs.map((x) => (x - mx) ** 2))), vy = Math.sqrt(sum(ys.map((y) => (y - my) ** 2)));
  return vx && vy ? +(c / (vx * vy)).toFixed(2) : null;
};
const sn2 = slotNights.filter((s) => s.known >= 2 && s.stops > 0);
const corrs = {
  n: sn2.length,
  revVsStops: corr(sn2.map((s) => s.stops), sn2.map((s) => s.rev)),
  revVsPax: corr(sn2.map((s) => s.pax), sn2.map((s) => s.rev)),
  rpbVsOcc: corr(sn2.map((s) => s.occ), sn2.map((s) => s.rpb)),
  rpbVsAsp: corr(sn2.map((s) => s.asp), sn2.map((s) => s.rpb)),
  rppVsAsp: corr(sn2.map((s) => s.asp), sn2.map((s) => s.revPerPax)),
};
// ASP bands: revenue per passenger by the slot-night's ASP band
const aspBands = [[0, 1200], [1200, 1500], [1500, 1800], [1800, 99999]].map(([a, b]) => {
  const s = sn2.filter((x) => x.asp >= a && x.asp < b);
  return { band: b > 9999 ? `₹${a}+` : `₹${a}–${b}`, n: s.length, revPerPax: s.length ? r0(sum(s.map((x) => x.rev)) / sum(s.map((x) => x.pax))) : null, rpb: s.length ? r0(sum(s.map((x) => x.rev)) / sum(s.map((x) => x.stops))) : null, occ: s.length ? +(avg(s.map((x) => x.occ)) * 100).toFixed(1) : null };
});
// slope of revenue per passenger on ASP (₹ per ₹100 of ticket price), slot-nights with ≥2 known buses
const slope = (xs, ys) => { const mx = avg(xs), my = avg(ys); const v = sum(xs.map((x) => (x - mx) ** 2)); return v ? sum(xs.map((x, i) => (x - mx) * (ys[i] - my))) / v : 0; };
// within-slot: subtract each slot's mean first, so the dinner slots' higher spend doesn't pose as an ASP effect
const slotMean = Object.fromEntries(NIGHT.map((l) => { const s = sn2.filter((x) => x.slot === l); return [l, { asp: avg(s.map((x) => x.asp)), rpp: avg(s.map((x) => x.revPerPax)) }]; }));
const aspSlope = +(slope(sn2.map((x) => x.asp - slotMean[x.slot].asp), sn2.map((x) => x.revPerPax - slotMean[x.slot].rpp)) * 100).toFixed(1);
corrs.rppVsAspWithinSlot = corr(sn2.map((x) => x.asp - slotMean[x.slot].asp), sn2.map((x) => x.revPerPax - slotMean[x.slot].rpp));
const occTot = {
  aspSlopePer100: aspSlope,
  days: occDays.length, from: occDays[0], to: occDays[occDays.length - 1],
  occ: +(sum(busRows.map((b) => b.sold)) / sum(busRows.map((b) => b.seats)) * 100).toFixed(1),
  asp: r0(sum(busRows.map((b) => (b.asp || 0) * b.sold)) / Math.max(1, sum(busRows.filter((b) => b.asp).map((b) => b.sold)))),
  seats: +(sum(busRows.map((b) => b.seats)) / busRows.length).toFixed(1),
  revPerPax: r0(sum(slotNights.map((s) => s.rev)) / sum(slotNights.map((s) => s.pax))),
  knownStops: busRows.length, allStops: sum(slotNights.map((s) => s.stops)),
};

// ---------- IntrCity (our own buses) as a stand-in for days with no Redbus report ----------
// Each IntrCity bus that stopped at T44 is matched to its trip (ic_trips.json, 1c-intrcity.ts):
// same vehicle, latest departure before the stop, within 14 hours. Day value = Σ sold / Σ seats, Σ revenue / Σ sold.
const icTrips = fs.existsSync(path.join(__dirname, 'ic_trips.json')) ? require('./ic_trips.json') : [];
const icByBus = new Map();
for (const t of icTrips) {
  if (t.status !== 'Completed' || !(t.total_seats > 0)) continue;
  if (!icByBus.has(t.bus)) icByBus.set(t.bus, []);
  icByBus.get(t.bus).push(t);
}
const atIst = (day, min) => new Date(Date.parse(day + 'T00:00:00Z') + min * 60e3).toISOString().slice(0, 16);
const icDay = new Map();
for (const v of d.visits) {
  if (!/intrcity/i.test(v.op)) continue;
  const at = atIst(v.day, v.min);
  const c = (icByBus.get(v.bus) || []).filter((t) => t.dep <= at && Date.parse(at + 'Z') - Date.parse(t.dep + 'Z') < 14 * 3600e3);
  if (!c.length) continue;
  const t = c[c.length - 1];
  const a = icDay.get(v.day) || { sold: 0, seats: 0, rev: 0, buses: 0 };
  a.sold += t.seats_sold; a.seats += t.total_seats; a.rev += Number(t.total_revenue); a.buses++;
  icDay.set(v.day, a);
}
const ic = (day) => { const a = icDay.get(day); return a && a.seats ? { occ: a.sold / a.seats * 100, asp: a.sold ? a.rev / a.sold : null, buses: a.buses } : null; };
// fit on days that have both: occupancy as a ratio (simplest, as good as a line), ASP as a line (clearly better)
const pairs = occDaily.map((r) => ({ r, i: ic(r.day) })).filter((p) => p.i);
const occRatio = sum(pairs.map((p) => p.r.occ)) / sum(pairs.map((p) => p.i.occ));
const aspPairs = pairs.filter((p) => p.i.asp && p.r.asp);
const mxA = avg(aspPairs.map((p) => p.i.asp)), myA = avg(aspPairs.map((p) => p.r.asp));
const icAspSlope = sum(aspPairs.map((p) => (p.i.asp - mxA) * (p.r.asp - myA))) / sum(aspPairs.map((p) => (p.i.asp - mxA) ** 2));
const icAspBase = myA - icAspSlope * mxA;
// leave-one-day-out error: each day predicted from a fit on all the other days
const looOcc = avg(pairs.map((p, k) => { const o = pairs.filter((_, j) => j !== k); return Math.abs(sum(o.map((q) => q.r.occ)) / sum(o.map((q) => q.i.occ)) * p.i.occ - p.r.occ); }));
const looAsp = avg(aspPairs.map((p, k) => {
  const o = aspPairs.filter((_, j) => j !== k), mx = avg(o.map((q) => q.i.asp)), my = avg(o.map((q) => q.r.asp));
  const b = sum(o.map((q) => (q.i.asp - mx) * (q.r.asp - my))) / sum(o.map((q) => (q.i.asp - mx) ** 2));
  return Math.abs(my + b * (p.i.asp - mx) - p.r.asp);
}));
const icCorr = (xs, ys) => { const mx = avg(xs), my = avg(ys); return sum(xs.map((x, i) => (x - mx) * (ys[i] - my))) / Math.sqrt(sum(xs.map((x) => (x - mx) ** 2)) * sum(ys.map((y) => (y - my) ** 2))); };
const icFit = {
  occRatio: +occRatio.toFixed(3), aspBase: r0(icAspBase), aspSlope: +icAspSlope.toFixed(3),
  // the working, so the page can show how the numbers come out
  sumOcc: +sum(pairs.map((p) => p.r.occ)).toFixed(1), sumIcOcc: +sum(pairs.map((p) => p.i.occ)).toFixed(1),
  meanOcc: +avg(pairs.map((p) => p.r.occ)).toFixed(2), meanIcOcc: +avg(pairs.map((p) => p.i.occ)).toFixed(2),
  aspDays: aspPairs.length, meanAsp: +myA.toFixed(1), meanIcAsp: +mxA.toFixed(1),
  sxy: r0(sum(aspPairs.map((p) => (p.i.asp - mxA) * (p.r.asp - myA)))), sxx: r0(sum(aspPairs.map((p) => (p.i.asp - mxA) ** 2))),
  looOcc: +looOcc.toFixed(1), looAsp: r0(looAsp), days: pairs.length,
  rOcc: +icCorr(pairs.map((p) => p.i.occ), pairs.map((p) => p.r.occ)).toFixed(2), rAsp: +icCorr(aspPairs.map((p) => p.i.asp), aspPairs.map((p) => p.r.asp)).toFixed(2),
};
const occByDayR = new Map(occDaily.map((r) => [r.day, r]));
const dayOcc = days.map((r) => {
  const p = occByDayR.get(r.day), i = ic(r.day);
  const icOcc = i ? +i.occ.toFixed(1) : null, icAsp = i && i.asp ? r0(i.asp) : null;
  if (p) return { day: r.day, occ: p.occ, asp: p.asp, icOcc, icAsp, icBuses: i ? i.buses : 0, status: 'Present' };
  if (i) return { day: r.day, occ: +(occRatio * i.occ).toFixed(1), asp: icAsp ? r0(icAspBase + icAspSlope * icAsp) : null, icOcc, icAsp, icBuses: i.buses, status: 'Predicted' };
  return { day: r.day, occ: null, asp: null, icOcc, icAsp, icBuses: 0, status: 'Missing' };
});
// ---------- upcoming days (to the end of the forecast horizon) ----------
// revenue + buses: the revenue model (predictDay). IntrCity occ + ASP: last 28 days' average for that weekday.
// Then the same IntrCity formula gives Avg occ % and ASP.
const icRecent = [...icDay.keys()].filter((dd) => dd > addDays(LAST, -28)).map((dd) => ({ dd, ...ic(dd) }));
const icWd = WD.map((_, w) => {
  const r = icRecent.filter((x) => wdOf(x.dd) === w);
  const all = r.length ? r : icRecent;
  return { occ: avg(all.map((x) => x.occ)), asp: avg(all.filter((x) => x.asp).map((x) => x.asp)),
    basis: all.map((x) => ({ day: x.dd, occ: +x.occ.toFixed(1), asp: x.asp ? r0(x.asp) : null })) };
});
const HORIZON_END = (() => { const mk = horizon[horizon.length - 1]; const [y, mo] = mk.split('-').map(Number); return `${mk}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; })();
const futureDays = [];
for (let dd = addDays(LAST, 1); dd <= HORIZON_END; dd = addDays(dd, 1)) {
  const p = predictDay(model, dd), w = icWd[wdOf(dd)];
  futureDays.push({
    day: dd, wd: WD[wdOf(dd)], total: r0(p.total), buses: r0(p.buses),
    occ: +(occRatio * w.occ).toFixed(1), asp: r0(icAspBase + icAspSlope * w.asp), icOcc: +w.occ.toFixed(1), icAsp: r0(w.asp), status: 'Forecast',
    basis: w.basis, revDay: r0(p.dayRev), revNight: r0(p.night), revLite: r0(p.lite),
  });
}
// month occupancy / ASP = average of the days (Present, Predicted and Forecast alike)
const occMonthAll = {};
for (const x of [...dayOcc, ...futureDays]) {
  const mk = x.day.slice(0, 7);
  occMonthAll[mk] ??= { occ: [], asp: [], present: 0, predicted: 0, forecast: 0 };
  if (x.occ != null) occMonthAll[mk].occ.push(x.occ);
  if (x.asp != null) occMonthAll[mk].asp.push(x.asp);
  occMonthAll[mk][x.status.toLowerCase()]++;
}
for (const mk of Object.keys(occMonthAll)) { const m = occMonthAll[mk]; occMonthAll[mk] = { occ: +avg(m.occ).toFixed(1), asp: r0(avg(m.asp)), present: m.present, predicted: m.predicted, forecast: m.forecast }; }
console.error('IntrCity fit', JSON.stringify(icFit), 'predicted', dayOcc.filter((x) => x.status === 'Predicted').length, 'missing', dayOcc.filter((x) => x.status === 'Missing').length);
// occupancy + ASP per month (buses matched to a Redbus row), and the last 28 days' level, carried into forecast months
const occAgg = (br) => (br.length ? {
  occ: +(sum(br.map((b) => b.sold)) / sum(br.map((b) => b.seats)) * 100).toFixed(1),
  asp: r0(sum(br.map((b) => (b.asp || 0) * b.sold)) / Math.max(1, sum(br.filter((b) => b.asp).map((b) => b.sold)))),
  days: new Set(br.map((b) => b.day)).size,
} : null);
const occMonthly = Object.fromEntries([...new Set(busRows.map((b) => b.day.slice(0, 7)))].map((mk) => [mk, occAgg(busRows.filter((b) => b.day.slice(0, 7) === mk))]));
const occRecent = { ...occAgg(busRows.filter((b) => b.day > addDays(LAST, -28))), from: addDays(LAST, -27), to: LAST };
const facts = {
  generatedAt: new Date().toISOString(), from: days[0].day, to: LAST, liteFrom: LITE_FROM,
  daily: days.map((r) => ({ day: r.day, wd: WD[r.wd], total: r.total, main: r.main, lite: r.lite, dayRev: r.dayRev, nightRev: r.nightRev, buses: r.buses, slots: Object.fromEntries([...DAYSLOTS, ...NIGHT].map((l) => [l, r.slots[l]])) })),
  monthly, weekday, slotAll: slotStats(days), slot28: slotStats(win28), daySlots28: daySlotStats(win28), slotMonth,
  model: {
    windowFrom: win28[0].day, windowTo: LAST,
    dayLevel: r0(model.dayLevel), liteLevel: r0(model.liteLevel),
    slots: Object.fromEntries(NIGHT.map((l) => [l, { busLevel: +model.slots[l].busLevel.toFixed(1), rpb: r0(model.slots[l].rpb), noBus: r0(model.slots[l].noBusShare * model.slots[l].noBusRev) }])),
    busWd: Object.fromEntries(NIGHT.map((l) => [l, model.slots[l].busWd.map((x) => +x.toFixed(2))])),
    dayWd: model.dayWd.map((x) => +x.toFixed(2)), liteWd: model.liteWd.map((x) => +x.toFixed(2)),
    trendPerMonth: Object.fromEntries(Object.entries(half).map(([k, v]) => [k, +((v - 1) * 100).toFixed(1)])),
    growthDecVsNov: Object.fromEntries(Object.entries(g).map(([k, v]) => [k, +((v - 1) * 100).toFixed(1)])),
  },
  backtest, mape: +mape.toFixed(1), dailyMape: +(avg(dailyErr) * 100).toFixed(1),
  forecast,
  occ: { tot: occTot, icFit, dayOcc, futureDays, occMonthAll, monthly: occMonthly, recent: occRecent, daily: occDaily, slot: occSlot, ops: occOps, corrs, aspBands,
    slotNights: slotNights.map((s) => ({ day: s.day, slot: s.slot, stops: s.stops, known: s.known, occ: s.occ == null ? null : +(s.occ * 100).toFixed(1), asp: s.asp == null ? null : r0(s.asp) })) },
};
fs.writeFileSync(path.join(__dirname, 'facts.json'), JSON.stringify(facts, null, 1));
console.log(JSON.stringify({ monthly, mape: facts.mape, dailyMape: facts.dailyMape, backtest, growth: facts.model.growthDecVsNov, forecast: forecast.map((f) => ({ m: f.month, flat: f.flat.total, perDay: f.flat.perDay, trend: f.trend.total, low: f.low, high: f.high, bus: f.flat.busesPerDay })), occTot, corrs, aspBands, occSlot }, null, 1));
