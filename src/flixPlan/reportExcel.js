/**
 * Builds the Flix report Excel ON the sheet Flix posted for that day:
 *
 *   rows 1-4  summary:        Expected | Arrived | Missed | Unexpected Arrivals
 *                 Total Buses     38        20        18          5
 *                 Dinner Break    30        18        12
 *                 Bio Break        8         2         6
 *   row 7     the sheet's own header, plus Status | In Time | Out Time
 *   then      every planned bus with its Status (Arrived / Missed) and T44 in / out time,
 *   bottom    buses that came but were not in the sheet: vehicle number,
 *             Break Type "-", Status "Unexpected", in / out time.
 *
 * Arrived = the planned vehicle number is in that day's Terminal 44 history (any operator);
 * Unexpected = a Flix bus in that history that is not in the sheet.
 * In / Out Time = the bus's arrival / departure in the T44 app, IST.
 */
const ExcelJS = require('exceljs');
const { cellValue, asDate, asHHMM, colKey } = require('./sheetIntake');
const { formatTimeAMPM } = require('../terminal44/dateFormat');

const plate = (v) => String(v ?? '').replace(/[\s-]/g, '').toUpperCase();
const SUMMARY_ROWS = 6; // summary block (4 rows) + 2 empty rows above the header
const COLOURS = { Arrived: 'FF1E7B34', Missed: 'FFC00000', Unexpected: 'FFB45F06' };
const statusFont = (base, status) => ({ ...(base || {}), bold: true, color: { argb: COLOURS[status] } });

/**
 * sheetBuffer: the .xlsx as posted. history: that day's departed T44 rows
 * ({bus_number, operator_name, scheduled_arrival, scheduled_departure}).
 * Returns { buffer, summary, result }.
 */
async function buildReport({ sheetBuffer, tripDate, history }) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(sheetBuffer);
  const ws = wb.worksheets[0];

  // Formulas -> their values, so nothing points at the wrong cell once rows shift.
  ws.eachRow({ includeEmpty: false }, (row) => row.eachCell({ includeEmpty: false }, (cell) => {
    const v = cell.value;
    if (v && typeof v === 'object' && !(v instanceof Date) && ('formula' in v || 'sharedFormula' in v || 'result' in v || 'error' in v)) {
      cell.value = cellValue(v) ?? null;
    }
  }));

  const header = ws.getRow(1);
  const names = (header.values || []).map((h) => String(cellValue(h) ?? '').trim());
  const col = (n) => names.findIndex((h) => h && colKey(h) === colKey(n)); // 1-based, -1 if missing
  const cDate = col('Date'), cDep = col('departureDate'), cVeh = col('Vehicle Numbers'), cBreak = col('Break Type');
  const cLine = col('lineName'), cTime = col('departureTime'), cUid = col('uid');
  let last = names.length - 1;
  const addCol = (n) => (col(n) > 0 ? col(n) : (++last, header.getCell(last).value = n, names[last] = n, last));
  const cStatus = addCol('Status'), cIn = addCol('In Time'), cOut = addCol('Out Time');
  for (const c of [cStatus, cIn, cOut]) {
    header.getCell(c).style = JSON.parse(JSON.stringify(header.getCell(1).style || {}));
    ws.getColumn(c).width = c === cStatus ? 12 : 11;
  }

  // Keep only this day's rows (a sheet may hold more than one day).
  for (let r = ws.rowCount; r >= 2; r--) {
    const row = ws.getRow(r);
    const d = asDate(cDep > 0 ? row.getCell(cDep).value : null) || asDate(cDate > 0 ? row.getCell(cDate).value : null);
    if (d !== tripDate) ws.spliceRows(r, 1);
  }

  const came = new Map();
  for (const h of history) { const p = plate(h.bus_number); if (p && !came.has(p)) came.set(p, h); }
  const time = (iso) => (iso ? formatTimeAMPM(iso) : '');

  const buses = [];
  const planned = new Set();
  const lastData = ws.rowCount;
  for (let r = 2; r <= lastData; r++) {
    const row = ws.getRow(r);
    const vehicle = plate(row.getCell(cVeh).value);
    planned.add(vehicle);
    const h = came.get(vehicle);
    const status = h ? 'Arrived' : 'Missed';
    row.getCell(cStatus).value = status;
    row.getCell(cStatus).font = statusFont(row.getCell(cVeh).font, status);
    row.getCell(cIn).value = h ? time(h.scheduled_arrival) : '';
    row.getCell(cOut).value = h ? time(h.scheduled_departure) : '';
    buses.push({
      line: String(row.getCell(cLine).value ?? ''), uid: cUid > 0 ? String(row.getCell(cUid).value ?? '').trim() : '', vehicle,
      break: cBreak > 0 ? String(row.getCell(cBreak).value ?? '').trim() : '',
      dep: cTime > 0 ? asHHMM(row.getCell(cTime).value) : null,
      status, in: row.getCell(cIn).value, out: row.getCell(cOut).value,
    });
  }

  // Unexpected: Flix buses at T44 that day, not in the sheet.
  const unexpected = [...came.values()]
    .filter((h) => /flix/i.test(h.operator_name || '') && !planned.has(plate(h.bus_number)))
    .sort((a, b) => String(a.scheduled_arrival).localeCompare(String(b.scheduled_arrival)))
    .map((h) => ({ vehicle: plate(h.bus_number), operator: h.operator_name || '', in: time(h.scheduled_arrival), out: time(h.scheduled_departure) }));
  const dateCellStyle = lastData >= 2 && cDate > 0 ? ws.getRow(2).getCell(cDate).numFmt : undefined;
  unexpected.forEach((u, i) => {
    const row = ws.getRow(lastData + 1 + i);
    if (cDate > 0) {
      const [y, m, d] = tripDate.split('-').map(Number);
      row.getCell(cDate).value = new Date(Date.UTC(y, m - 1, d));
      if (dateCellStyle) row.getCell(cDate).numFmt = dateCellStyle;
    }
    row.getCell(cVeh).value = u.vehicle;
    if (cBreak > 0) row.getCell(cBreak).value = '-';
    row.getCell(cStatus).value = 'Unexpected';
    row.getCell(cStatus).font = statusFont(ws.getRow(2).getCell(cVeh).font, 'Unexpected');
    row.getCell(cIn).value = u.in;
    row.getCell(cOut).value = u.out;
  });

  // Summary: Total, then one row per Break Type in the sheet's order.
  const groups = ['Total Buses', ...new Set(buses.map((b) => b.break).filter(Boolean))];
  const stat = (g) => {
    const bs = g === 'Total Buses' ? buses : buses.filter((b) => b.break === g);
    const arrived = bs.filter((b) => b.status === 'Arrived').length;
    return { expected: bs.length, arrived, missed: bs.length - arrived };
  };
  const summary = { ...stat('Total Buses'), unexpected: unexpected.length };
  const summaryRows = groups.map((g) => { const s = stat(g); return [g, s.expected, s.arrived, s.missed, g === 'Total Buses' ? unexpected.length : '']; });

  ws.spliceRows(1, 0, ...Array.from({ length: SUMMARY_ROWS }, () => []));
  const head = ws.getRow(1);
  ['Expected', 'Arrived', 'Missed', 'Unexpected Arrivals'].forEach((t, i) => { head.getCell(2 + i).value = t; head.getCell(2 + i).font = { bold: true }; });
  groups.forEach((g, i) => {
    const s = stat(g), row = ws.getRow(2 + i);
    row.getCell(1).value = g;
    row.getCell(1).font = { bold: true };
    row.getCell(2).value = s.expected;
    row.getCell(3).value = s.arrived;
    row.getCell(4).value = s.missed;
    if (g === 'Total Buses') row.getCell(5).value = unexpected.length;
  });

  const lastRow = SUMMARY_ROWS + 1 + buses.length + unexpected.length;
  ws.autoFilter = { from: { row: SUMMARY_ROWS + 1, column: 1 }, to: { row: lastRow, column: last } };
  ws.views = [{ state: 'frozen', ySplit: SUMMARY_ROWS + 1 }];

  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), summary, summaryRows, result: { buses, unexpected } };
}

module.exports = { buildReport };
