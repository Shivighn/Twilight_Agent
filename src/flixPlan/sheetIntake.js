/**
 * Daily Flix plan sheet from WhatsApp.
 *
 * Every day an .xlsx with the same columns as the monthly sheet is posted in the
 * Flix sheet WhatsApp group (FLIX_PLAN_SHEET_GROUP). This file reads it and, for each
 * date in it, keeps the file as data/flix_plan/sheets/<YYYY-MM-DD>.xlsx and stores the
 * planned buses in public.t44_flix_daily_report (./store.js, one row per trip date).
 * The morning report (./index.js) edits that file into the report Excel.
 *
 * Columns (first row), same as scripts/flix_plan_import.py: Date, lineName, uid,
 * departureStation, arrivalStation, departureTime, departureDate, concessionOwner,
 * assignments, Vehicle Numbers. The daily sheet has no departureDate / concessionOwner
 * and an extra "Break Type" (Dinner / Bio break at T44): both layouts are read.
 * The day of a row is departureDate (e.g. 2026-12-16T17:00:00+05:30) when present, else Date.
 * A sheet posted again for the same day replaces that day's row (until its report is sent).
 */
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const config = require('../config');
const logger = require('../utils/logger');
const store = require('./store');

const TAG = '[FlixSheet]';
const SHEETS_DIR = path.join(__dirname, '..', '..', 'data', 'flix_plan', 'sheets');
const sheetFile = (date) => path.join(SHEETS_DIR, `${date}.xlsx`);
const REQUIRED = ['Date', 'lineName', 'departureStation', 'arrivalStation', 'departureTime', 'Vehicle Numbers'];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const pad = (n) => String(n).padStart(2, '0');

// Cell -> plain value: formula cells give their result, rich text its text, error cells
// their code ("#N/A"), the same as openpyxl gives scripts/flix_plan_import.py.
function cellValue(v) {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) return cellValue(v.result);
    if ('error' in v) return v.error;
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return v.text;
  }
  return v;
}

// "2026-12-16", "2026-12-16T17:00:00+05:30", "16.12.2026" / "16/12/2026" / "16-12-2026"
// (day first) or an Excel date -> "2026-12-16"
function asDate(v) {
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  const s = String(v ?? '').trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  return dmy ? `${dmy[3]}-${pad(Number(dmy[2]))}-${pad(Number(dmy[1]))}` : null;
}

// "17:00", "17:00:00" or an Excel time (a Date on 1899-12-30, UTC) -> "17:00"
function asHHMM(v) {
  if (v instanceof Date) return `${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}`;
  const m = String(v ?? '').match(/(\d{1,2}):(\d{2})/);
  return m ? `${pad(Number(m[1]))}:${m[2]}` : null;
}

const plate = (v) => String(v ?? '').replace(/[\s-]/g, '').toUpperCase();
// Column names are matched loosely: case, spaces / punctuation and a plural "s" don't matter,
// so "Vehicle Number", "vehicle numbers" and "Vehicle_Numbers" are the same column.
const colKey = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
const partnerOf = (a) => (String(a ?? '').match(/"partner":.*?"name":"([^"]*)"/) || [])[1]?.trim() || null;

/** Buffer of an .xlsx -> { plan: [{date, line, uid, from, to, dep, vehicle, partner}], skipped } */
async function parseSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('the file has no sheet');
  const header = (ws.getRow(1).values || []).map((h) => String(cellValue(h) ?? '').trim());
  const col = {};
  header.forEach((h, i) => { if (h && col[colKey(h)] == null) col[colKey(h)] = i; });
  const has = (name) => col[colKey(name)] != null;
  const missing = REQUIRED.filter((c) => !has(c));
  if (missing.length) throw new Error(`missing columns: ${missing.join(', ')} (found: ${header.filter(Boolean).join(', ')})`);
  const get = (row, name) => (has(name) ? cellValue(row.getCell(col[colKey(name)]).value) : undefined);

  const plan = [];
  let skipped = 0;
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const date = asDate(get(row, 'departureDate')) || asDate(get(row, 'Date'));
    const line = String(get(row, 'lineName') ?? '').trim();
    // "Vehicle Numbers" is a formula over "assignments"; if a sheet comes without saved
    // formula results, read the plateNumber from assignments directly.
    const vehicle = plate(get(row, 'Vehicle Numbers')) ||
      plate((String(get(row, 'assignments') ?? '').match(/"plateNumber":"([^"]+)"/) || [])[1]);
    // Same rule as scripts/flix_plan_import.py: a row needs a date, a line and a vehicle.
    if (!date || !line || !vehicle) { skipped++; return; }
    plan.push({
      date,
      line,
      uid: !has('uid') ? null : String(get(row, 'uid') ?? '').trim(),
      from: String(get(row, 'departureStation') ?? '').trim(),
      to: String(get(row, 'arrivalStation') ?? '').trim(),
      dep: asHHMM(get(row, 'departureTime')),
      vehicle,
      partner: !has('assignments') ? null : partnerOf(get(row, 'assignments')),
      break: !has('Break Type') ? null : String(get(row, 'Break Type') ?? '').trim() || null,
    });
  });
  plan.sort((a, b) => a.date.localeCompare(b.date) || (a.dep || '').localeCompare(b.dep || '') || a.line.localeCompare(b.line));
  return { plan, skipped };
}

/** Keeps the file and stores its buses under every date it holds. Returns { date: count }. */
async function saveDays(plan, buffer) {
  fs.mkdirSync(SHEETS_DIR, { recursive: true });
  const byDay = {};
  for (const p of plan) (byDay[p.date] ??= []).push(p);
  for (const [day, rows] of Object.entries(byDay)) {
    fs.writeFileSync(`${sheetFile(day)}.tmp`, buffer);
    fs.renameSync(`${sheetFile(day)}.tmp`, sheetFile(day));
    await store.saveSheet(day, rows);
  }
  return Object.fromEntries(Object.entries(byDay).map(([d, r]) => [d, r.length]));
}

// WhatsApp can deliver the same message twice (e.g. our own post as "append" and again as
// "notify"): handle each message id once.
const seen = new Set();
const firstTime = (id) => {
  if (!id) return true;
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 500) seen.delete(seen.values().next().value);
  return true;
};

const isSheetGroup = (chatName) =>
  !!config.flixPlan.sheetGroup && (chatName || '').toLowerCase().includes(config.flixPlan.sheetGroup.toLowerCase());

/**
 * Called for every incoming message. Returns true when the message was an .xlsx in
 * the Flix sheet group (handled here), false for everything else. Sends nothing to
 * the group: the result only goes to the logs.
 */
async function handleFlixSheetMessage(message, chatName) {
  if (!isSheetGroup(chatName) || message.type !== 'document') return false;
  const name = message.filename || '';
  if (!firstTime(message.id?.id)) {
    logger.info(`${TAG} "${name}" (${message.id.id}) already handled — duplicate delivery ignored`);
    return true;
  }
  // Not an .xlsx: leave it to the other handlers (the sheet group may also be a working group).
  if (message.mimetype !== XLSX_MIME && !/\.xlsx$/i.test(name)) return false;
  // Our own report Excel, posted back into the same group: not a plan sheet.
  if (/^Flix_Report_/i.test(name)) {
    logger.info(`${TAG} "${name}" in "${chatName}" is our own report — ignored`);
    return true;
  }
  try {
    const media = await message.downloadMedia();
    const buffer = Buffer.from(media.data, 'base64');
    const { plan, skipped } = await parseSheet(buffer);
    if (!plan.length) throw new Error(`no planned buses found (${skipped} row(s) skipped)`);
    const saved = await saveDays(plan, buffer);
    logger.info(`${TAG} "${name}" from "${chatName}": saved ${Object.entries(saved).map(([d, n]) => `${d} (${n} buses)`).join(', ')}` +
      (skipped ? `; skipped ${skipped} row(s) with no date / line / vehicle` : ''));
    // The report for each date in the sheet is sent right away (once per date).
    const { runOnce } = require('./index'); // required here: index.js requires this file
    for (const day of Object.keys(saved)) {
      const r = await runOnce({ dateOverride: day, noticeTo: chatName });
      logger.info(`${TAG} report for ${day} -> "${config.flixPlan.whatsappGroupId}": ${r.sent ? 'sent' : r.alreadySent ? 'already sent before' : 'not sent'}`);
    }
  } catch (err) {
    logger.error(`${TAG} Could not read "${name}" from "${chatName}": ${err.message}`);
  }
  return true;
}

module.exports = { handleFlixSheetMessage, parseSheet, saveDays, sheetFile, cellValue, asDate, asHHMM, colKey };
