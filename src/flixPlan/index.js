/**
 * Morning "Flix plan vs Terminal 44" report, sent as an Excel.
 *
 * Plan:  the day's sheet Flix posts in the Flix sheet WhatsApp group, stored by
 *        ./sheetIntake.js: the file as data/flix_plan/sheets/<date>.xlsx, its buses in
 *        public.t44_flix_daily_report (one row per trip date).
 *        The report for day D (sent on D+1 morning) needs D's sheet; without it the
 *        group gets "Can't find the Flix Excel for <D>" instead, once.
 * Came:  Terminal 44 history for that business day (04:00 -> next day 04:00 IST),
 *        matched by vehicle number (any operator name).
 * Report: that same sheet with a summary on top (Expected / Arrived / Missed /
 *        Unexpected), Status / In Time / Out Time per bus, and unexpected Flix buses
 *        at the bottom (./reportExcel.js). Caption: the same counts.
 * Duplicates: the table row's report_sent_at is claimed before sending, so a day's
 *        report goes out once, whatever restarts or re-runs happen.
 */
const fs = require('fs');
const config = require('../config');
const logger = require('../utils/logger');
const { fetchDepartedHistory } = require('../terminal44/historyFetcher');
const { yesterdayISTDateString } = require('../terminal44/dateFormat');
const { sendToGroupWithRetry } = require('../whatsapp/client');
const { buildReport } = require('./reportExcel');
const { buildReportImage } = require('./reportImage');
const store = require('./store');
const { sheetFile } = require('./sheetIntake');

const TAG = '[FlixPlan]';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const pretty = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const dayLabel = (iso) => `${Number(iso.slice(8, 10))}-${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const fileNameFor = (iso) => `Flix_Report_${pretty(iso).replace(/ /g, '-')}.xlsx`;

function caption(dateStr, s) {
  return [
    `*${dayLabel(dateStr)} Flix Bus Missed report*`,
    `Expected - ${s.expected}`,
    `Arrived - ${s.arrived}`,
    `Missed - ${s.missed}`,
    `Unexpected - ${s.unexpected}`,
  ].join('\n');
}

/** Builds the report for `dateStr` from a sheet buffer (also used by the preview script). */
async function makeReport(dateStr, sheetBuffer) {
  const history = await fetchDepartedHistory(dateStr, ''); // every operator
  const r = await buildReport({ sheetBuffer, tripDate: dateStr, history });
  const image = await buildReportImage(`${pretty(dateStr)} - Flix Bus Missed report`, r.summaryRows, r.result);
  return { ...r, image, caption: caption(dateStr, r.summary), fileName: fileNameFor(dateStr) };
}

const istTime = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/**
 * One run for `dateOverride` or yesterday. A day's report is sent once, ever:
 * report_sent_at is claimed before sending.
 * preview:   build and return, send nothing, write nothing.
 * noticeTo:  group name; when the day was already sent, say so there (the group the sheet
 *            was posted in again) instead of skipping silently (the morning run).
 */
async function runOnce({ dateOverride, preview = false, noticeTo = null } = {}) {
  const dateStr = dateOverride || yesterdayISTDateString();
  const group = config.flixPlan.whatsappGroupId;
  const day = await store.getDay(dateStr);

  const file = sheetFile(dateStr);
  if (!day || !(day.plan || []).length || !fs.existsSync(file)) {
    const text = `*${dayLabel(dateStr)} Flix Bus Missed report*\nThe Flix Excel for ${pretty(dateStr)} has not been posted in the Flix sheet group yet. The report will be sent as soon as it is posted.`;
    logger.warn(`${TAG} ${dateStr}: no Flix sheet stored for that day`);
    if (preview) return { dateStr, text, noSheet: true };
    if (!(await store.claimNoSheet(dateStr))) {
      logger.info(`${TAG} ${dateStr}: "no Excel" message already sent — skipping`);
      return { dateStr, skipped: true, noSheet: true };
    }
    await sendToGroupWithRetry(group, { text }, { tag: TAG });
    logger.info(`${TAG} Sent "no Excel for ${dateStr}" to "${group}"`);
    return { dateStr, sent: true, noSheet: true };
  }

  const alreadySent = async (at) => {
    logger.info(`${TAG} ${dateStr} already sent at ${new Date(at).toISOString()} — not sending again`);
    if (noticeTo) {
      await sendToGroupWithRetry(noticeTo, {
        text: `*${dayLabel(dateStr)} Flix Bus Missed report*\nThis sheet was already posted; the report for ${pretty(dateStr)} was sent on ${istTime(at)}, so it is not sent again.`,
      }, { tag: TAG });
    }
    return { dateStr, skipped: true, alreadySent: true };
  };
  if (day.report_sent_at && !preview) return alreadySent(day.report_sent_at);

  const report = await makeReport(dateStr, fs.readFileSync(file));
  const s = report.summary;
  logger.info(`${TAG} ${dateStr}: expected ${s.expected}, arrived ${s.arrived}, missed ${s.missed}, unexpected ${s.unexpected}`);
  if (preview) return { dateStr, ...report };

  if (!(await store.claimSend(dateStr, group))) {
    const now = await store.getDay(dateStr);
    return alreadySent(now?.report_sent_at || new Date());
  }
  try {
    await sendToGroupWithRetry(group, {
      document: report.buffer, mimetype: XLSX_MIME, fileName: report.fileName, caption: report.caption,
    }, { tag: TAG });
  } catch (err) {
    await store.releaseSend(dateStr).catch(() => {});
    throw err;
  }
  // The picture of the same report; the Excel already went out, so a failure here is only logged.
  await sendToGroupWithRetry(group, { image: report.image }, { tag: TAG, attempts: 2 })
    .catch((e) => logger.warn(`${TAG} report image for ${dateStr} not sent: ${e.message}`));
  await store.saveResult(dateStr, s, report.result).catch((e) => logger.warn(`${TAG} could not save result for ${dateStr}: ${e.message}`));
  logger.info(`${TAG} Sent ${report.fileName} to "${group}"`);
  return { dateStr, sent: true, summary: s };
}

module.exports = { runOnce, makeReport, caption };
