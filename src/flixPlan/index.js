/**
 * Morning "Flix plan vs Terminal 44" message.
 *
 * Plan:  Flix's monthly sheet, converted by scripts/flix_plan_import.py into
 *        data/flix_plan/<YYYY-MM>.json — one row per planned bus per line per date.
 * Came:  Terminal 44 history for that business day (04:00 -> next day 04:00 IST),
 *        the same source as the Flix arrival report (src/terminal44/historyFetcher.js),
 *        matched by vehicle number (any operator name, so a Flix bus logged under
 *        its partner's name still counts).
 *
 * Message: planned count, who came, who did NOT come (with line id, departure,
 * route and partner), and Flix buses that came but were not in the plan.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { fetchDepartedHistory } = require('../terminal44/historyFetcher');
const { yesterdayISTDateString } = require('../terminal44/dateFormat');
const { isAlreadySent, markSent } = require('../terminal44/doneMarker');
const { sendToGroupWithRetry } = require('../whatsapp/client');

const TAG = '[FlixPlan]';
const PLAN_DIR = path.join(__dirname, '..', '..', 'data', 'flix_plan');
const MARKER = 'last_sent_flix_plan';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const plate = (v) => String(v || '').replace(/[\s-]/g, '').toUpperCase();
const pretty = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

/** Planned buses for `dateStr`, from data/flix_plan/<YYYY-MM>.json. */
function planFor(dateStr) {
  const file = path.join(PLAN_DIR, `${dateStr.slice(0, 7)}.json`);
  if (!fs.existsSync(file)) return null; // no sheet loaded for that month
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  return all.filter((p) => p.date === dateStr);
}

function buildMessage(dateStr, planned, cameSet, extras) {
  const came = planned.filter((p) => cameSet.has(plate(p.vehicle)));
  const missed = planned.filter((p) => !cameSet.has(plate(p.vehicle)));
  const out = [
    `*${Number(dateStr.slice(8, 10))}-${MONTHS[Number(dateStr.slice(5, 7)) - 1]} Flix Bus Missed report*`,
    `Total Planned - ${planned.length}`,
    extras.length
      ? `Came ${came.length + extras.length} (${came.length}+${extras.length} Unexpected Bus)`
      : `Came ${came.length}`,
    `Did not come ${missed.length}`,
  ];
  if (missed.length) {
    out.push('', `*Did not come (${missed.length})*`);
    missed.forEach((p, i) => out.push(`${i + 1}. ${p.line}: ${p.vehicle}`));
  } else {
    out.push('', `All ${planned.length} planned buses came.`);
  }
  return { text: out.join('\n'), came: came.length, missed: missed.length };
}

/**
 * One run for `dateOverride` or yesterday. `preview`: build and return the
 * message without sending or marking it sent.
 */
async function runOnce({ dateOverride, preview = false } = {}) {
  const dateStr = dateOverride || yesterdayISTDateString();
  if (!preview && isAlreadySent(dateStr, MARKER)) {
    logger.info(`${TAG} ${dateStr} already sent — skipping`);
    return { dateStr, skipped: true };
  }

  const planned = planFor(dateStr);
  if (planned === null) {
    throw new Error(`${TAG} No Flix plan loaded for ${dateStr.slice(0, 7)} — add data/flix_plan/${dateStr.slice(0, 7)}.json (scripts/flix_plan_import.py)`);
  }
  if (!planned.length) {
    logger.info(`${TAG} Flix plan has no buses on ${dateStr} — nothing to send`);
    return { dateStr, skipped: true, text: '(no planned buses that day)' };
  }

  // Every departed bus of the business day, any operator ('' matches all).
  const rows = await fetchDepartedHistory(dateStr, '');
  const cameSet = new Set(rows.map((r) => plate(r.bus_number)).filter(Boolean));
  const plannedSet = new Set(planned.map((p) => plate(p.vehicle)));
  const extras = [...new Set(rows
    .filter((r) => /flix/i.test(r.operator_name || '') && !plannedSet.has(plate(r.bus_number)))
    .map((r) => plate(r.bus_number))
    .filter(Boolean))].sort();

  const { text, came, missed } = buildMessage(dateStr, planned, cameSet, extras);
  logger.info(`${TAG} ${dateStr}: planned ${planned.length}, came ${came}, did not come ${missed}, extra Flix ${extras.length}`);
  if (preview) return { dateStr, text };

  const group = config.flixPlan.whatsappGroupId;
  await sendToGroupWithRetry(group, { text }, { tag: TAG });
  markSent(dateStr, MARKER);
  logger.info(`${TAG} Sent ${dateStr} to "${group}"`);
  return { dateStr, sent: true };
}

module.exports = { runOnce, buildMessage, planFor };
