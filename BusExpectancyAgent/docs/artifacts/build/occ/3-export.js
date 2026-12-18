/*
 * Writes the dashboard's data files from facts.json (2-analyze.js): export/<name>.json, each {rows, meta}.
 * meta carries the code that made the numbers (1-data.ts, 2-analyze.js), read from disk.
 */
const fs = require('fs');
const path = require('path');
const f = require('./facts.json');

const OUT = path.join(__dirname, 'export');
fs.mkdirSync(OUT, { recursive: true });
const code = (file, lang) => ({ label: file, value: fs.readFileSync(path.join(__dirname, file), 'utf8'), type: 'code', lang });
const META = [
  { label: 'Input', value: `Terminal 44 database (read only): terminal_daily_sales_reports, t44_todays_occupancy_dailyreport_data, terminal_bus_bay_display; Redbus occupancy CSVs from WhatsApp for days before the table (1b-csv.js); IntrCity trips from the main database, read only (1c-intrcity.ts); ${f.from} to ${f.to}` },
  { label: 'Made', value: f.generatedAt },
  code('1-data.ts', 'typescript'),
  code('1b-csv.js', 'javascript'),
  code('1c-intrcity.ts', 'typescript'),
  code('2-analyze.js', 'javascript'),
];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const mLabel = (mk) => `${MON[Number(mk.slice(5, 7)) - 1]} ${mk.slice(0, 4)}`;
const write = (name, rows) => fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ rows, meta: META }));

// ---- tab 1: one row per day; days with no Redbus report predicted from IntrCity ----
const dayOcc = new Map(f.occ.dayOcc.map((x) => [x.day, x]));
write('days', f.daily.map((r) => {
  const o = dayOcc.get(r.day) || {};
  return { day: r.day, weekday: r.wd, occupancy_pct: o.occ ?? null, asp: o.asp ?? null, ic_occupancy_pct: o.icOcc ?? null, ic_asp: o.icAsp ?? null,
    ic_buses: o.icBuses ?? 0, buses: r.buses, revenue: r.total, status: o.status || 'Missing' };
}).concat(f.occ.futureDays.map((x) => ({
  day: x.day, weekday: x.wd, occupancy_pct: x.occ, asp: x.asp, ic_occupancy_pct: x.icOcc, ic_asp: x.icAsp, ic_buses: null,
  buses: x.buses, revenue: x.total, status: 'Forecast',
  // past same-weekdays behind the IntrCity average, flat text: day:occ:asp;day:occ:asp
  ic_basis: x.basis.map((b) => `${b.day}:${b.occ}:${b.asp ?? ''}`).join(';'), rev_daytime: x.revDay, rev_night: x.revNight, rev_lite: x.revLite,
}))));
// ---- tab 2: one row per day per slot ----
const SLOTS = ['7 AM-12 PM', '12 PM-4 PM', '4 PM-7 PM', '7-8 PM', '8-9 PM', '9-10 PM', '10-11 PM', '11-12 AM', 'After 12 AM'];
const sn = new Map(f.occ.slotNights.map((s) => [s.day + '|' + s.slot, s]));
const daySlots = [];
for (const r of f.daily) for (const l of SLOTS) {
  const s = r.slots[l], o = sn.get(r.day + '|' + l);
  daySlots.push({ id: r.day + ' ' + l, day: r.day, weekday: r.wd, slot: l, occupancy_pct: o ? o.occ : null, asp: o ? o.asp : null, buses: s.buses, revenue: s.rev + s.lite });
}
write('day_slots', daySlots);
// ---- tab 3: one row per month, actual then forecast ----
const fc = new Map(f.forecast.map((x) => [x.month, x]));
const t0 = f.occ.tot;
const occCols = (mk) => { const o = f.occ.occMonthAll[mk] || {}; return { occupancy_pct: o.occ ?? null, asp: o.asp ?? null, days_present: o.present || 0, days_predicted: o.predicted || 0, days_forecast: o.forecast || 0 }; };
const monthRows = [];
for (const m of f.monthly) {
  const x = fc.get(m.month);
  if (!x) {
    monthRows.push({ month: m.month, label: mLabel(m.month), kind: 'Actual', days: m.days, buses: m.buses, buses_per_day: m.busesPerDay,
      ...occCols(m.month), revenue: m.total, revenue_per_day: m.totalPerDay, low: null, high: null, actual_so_far: m.total });
  }
}
for (const x of f.forecast) {
  const part = x.actualDays > 0;
  monthRows.push({ month: x.month, label: mLabel(x.month), kind: part ? `Actual ${x.actualDays} days + forecast` : 'Forecast', days: x.days,
    buses: Math.round(x.flat.busesPerDay * x.days), buses_per_day: x.flat.busesPerDay,
    ...occCols(x.month),
    revenue: x.flat.total, revenue_per_day: x.flat.perDay, low: x.low, high: x.high, actual_so_far: x.actualSoFar });
}
write('months', monthRows);
// past weeks: each predicted from the 28 days before it (main counter only, so October compares like with like)
write('backtest', f.backtest.map((b) => ({ week: b.week, actual: b.actual, predicted: b.predicted, error_pct: b.errPct })));
const t = f.occ.tot, c = f.occ.corrs;
// one-row summary of the occupancy layer + the model's levels, for headline numbers and the what-if
write('model', [{
  occ_from: t.from, occ_to: t.to, occ_days: t.days, occupancy_pct: t.occ, asp: t.asp, seats_per_bus: t.seats, rev_per_passenger: t.revPerPax,
  asp_slope_per_100: t.aspSlopePer100, stops_with_occupancy: t.knownStops, stops_all: t.allStops,
  corr_rev_stops: c.revVsStops, corr_rev_pax: c.revVsPax, corr_rpb_occ: c.rpbVsOcc, corr_rpb_asp: c.rpbVsAsp, corr_rpp_asp_within_slot: c.rppVsAspWithinSlot, corr_n: c.n,
  window_from: f.model.windowFrom, window_to: f.model.windowTo, daytime_per_day: f.model.dayLevel, lite_per_day: f.model.liteLevel,
  trend_buses_pct: f.model.trendPerMonth.buses, trend_rpb_pct: f.model.trendPerMonth.rpb, trend_daytime_pct: f.model.trendPerMonth.day, trend_lite_pct: f.model.trendPerMonth.lite,
  dec_vs_nov_buses_pct: f.model.growthDecVsNov.buses, dec_vs_nov_rpb_pct: f.model.growthDecVsNov.rpb, dec_vs_nov_daytime_pct: f.model.growthDecVsNov.day, dec_vs_nov_lite_pct: f.model.growthDecVsNov.lite,
  ic_occ_ratio: f.occ.icFit.occRatio, ic_sum_occ: f.occ.icFit.sumOcc, ic_sum_ic_occ: f.occ.icFit.sumIcOcc, ic_mean_occ: f.occ.icFit.meanOcc, ic_mean_ic_occ: f.occ.icFit.meanIcOcc,
  ic_asp_days: f.occ.icFit.aspDays, ic_mean_asp: f.occ.icFit.meanAsp, ic_mean_ic_asp: f.occ.icFit.meanIcAsp, ic_sxy: f.occ.icFit.sxy, ic_sxx: f.occ.icFit.sxx, ic_asp_base: f.occ.icFit.aspBase, ic_asp_slope: f.occ.icFit.aspSlope, ic_occ_error_pts: f.occ.icFit.looOcc, ic_asp_error: f.occ.icFit.looAsp, ic_fit_days: f.occ.icFit.days, ic_r_occ: f.occ.icFit.rOcc, ic_r_asp: f.occ.icFit.rAsp,
  backtest_week_error_pct: f.mape, backtest_day_error_pct: f.dailyMape, data_from: f.from, data_to: f.to, lite_from: f.liteFrom,
}]);
for (const n of fs.readdirSync(OUT)) console.log(n, fs.statSync(path.join(OUT, n)).size);
