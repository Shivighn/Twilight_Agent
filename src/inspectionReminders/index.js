/**
 * Inspection reminders (spec: "Inspection reminder.md" in the repo root).
 *
 *   Morning (12:00 PM IST) -> Post-Trip inspections of YESTERDAY's trips still "Scheduled"
 *   Evening ( 9:30 PM IST) -> Pre-Trip  inspections of TODAY's trips still "Scheduled"
 *
 * inspection_submissions has no date/type columns, so both are derived:
 *   trip date <- 8-digit suffix of trip_id      ("1546_20260803" -> 2026-08-03)
 *   type      <- form_version_id substring      ("pre-trip-base-hyd-inspection-v3" -> Pre-Trip)
 * The DB filter (LIKE) is only approximate, so every row is re-checked here.
 *
 * Each submission_id is reported once: ids are recorded in a store on disk
 * only after a successful send, so a failed send is retried by the next run
 * of the same job on the same day (e.g. the preview/manual path) — and the
 * send itself retries for ~5 minutes if WhatsApp is momentarily down.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const db = require('../fleetIssues/db');
const { sendToGroupWithRetry } = require('../whatsapp/client');

const TAG = '[InspectionReminders]';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const STORE = path.join(config.storage.dir, 'inspection-reminders', 'sent_ids.json');
const KEEP_DAYS = 60; // ids older than this are dropped from the store (their trips are long done)

const JOBS = {
  'post-trip': { name: 'post-trip-noon', type: 'Post-Trip', offsetDays: -1, header: 'Morning Pending Inspections' },
  'pre-trip': { name: 'pre-trip-night', type: 'Pre-Trip', offsetDays: 0, header: 'Evening Pending Inspections' },
};

// ---- dates (configured timezone, IST) ---------------------------------------

const localDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: config.inspection.timezone }).format(d);
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const prettyDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};

// ---- derived fields -----------------------------------------------------------

/** "1546_20260803" -> "2026-08-03"; null if trip_id has no 8-digit date suffix. */
function deriveDateFromTripId(tripId) {
  const m = /_(\d{4})(\d{2})(\d{2})$/.exec(String(tripId || '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** form_version_id -> "Post-Trip" | "Pre-Trip" | null (post-trip checked first). */
function deriveType(formVersionId) {
  const f = String(formVersionId || '').toLowerCase();
  if (f.includes('post-trip')) return 'Post-Trip';
  if (f.includes('pre-trip')) return 'Pre-Trip';
  return null;
}

// ---- dedup store ---------------------------------------------------------------

function loadSent() {
  try {
    const raw = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    // Old format (plain array of ids) is still accepted.
    if (Array.isArray(raw)) return Object.fromEntries(raw.map((id) => [id, localDate()]));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function markSent(ids) {
  const sent = loadSent();
  const today = localDate();
  for (const id of ids) sent[id] = today;
  const cutoff = addDays(today, -KEEP_DAYS);
  for (const [id, day] of Object.entries(sent)) if (day < cutoff) delete sent[id];
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  const tmp = `${STORE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sent, null, 2));
  fs.renameSync(tmp, STORE); // atomic: a crash mid-write never corrupts the store
}

// ---- job ---------------------------------------------------------------------------

/** Pending (still Scheduled) inspections of `type` for trip date `isoDate`, exact-filtered. */
async function fetchPending(type, isoDate) {
  const ymd = isoDate.replace(/-/g, '');
  const rows = await db.query('inspection_submissions', {
    select: 'submission_id,vehicle_number,trip_id,form_version_id,status',
    filters: {
      status: 'eq.Scheduled',
      form_version_id: `ilike.*${type.toLowerCase()}*`,
      trip_id: `like.*_${ymd}`,
    },
    order: 'vehicle_number.asc',
  });
  return rows.filter((r) => r.status === 'Scheduled' && deriveType(r.form_version_id) === type && deriveDateFromTripId(r.trip_id) === isoDate);
}

function mentionNumbers() {
  return config.inspection.mentionNumbers.map((n) => String(n).replace(/\D/g, '')).filter(Boolean);
}

function buildMessage(job, isoDate, rows, mentions) {
  const lines = [`${job.header}: ${prettyDate(isoDate)} (${rows.length} pending)`];
  for (const r of rows) lines.push(r.vehicle_number || '(no vehicle number)');
  if (mentions.length) lines.push('', mentions.map((n) => `@${n}`).join(' '));
  return lines.join('\n');
}

/**
 * Run one job ("post-trip" | "pre-trip"). With `preview`, builds the message
 * and returns it without sending or touching the dedup store.
 */
async function runJob(key, { preview = false } = {}) {
  const job = JOBS[key];
  if (!job) throw new Error(`${TAG} Unknown job "${key}" — use post-trip or pre-trip`);
  const isoDate = addDays(localDate(), job.offsetDays);

  const found = await fetchPending(job.type, isoDate);
  const sent = loadSent();
  const fresh = found.filter((r) => !sent[r.submission_id]);
  const summary = `${job.name} (${job.type}, ${isoDate}) — found=${found.length} skipped=${found.length - fresh.length} newly_triggered=${fresh.length}`;

  if (!fresh.length) {
    logger.info(`${TAG} ${summary} failures=0 — nothing to send`);
    return { job: job.name, date: isoDate, found: found.length, sent: 0, text: null };
  }

  const mentions = mentionNumbers();
  const text = buildMessage(job, isoDate, fresh, mentions);
  if (preview) {
    logger.info(`${TAG} PREVIEW ${summary}`);
    return { job: job.name, date: isoDate, found: found.length, sent: 0, text };
  }

  const content = mentions.length ? { text, mentions: mentions.map((n) => `${n}@s.whatsapp.net`) } : { text };
  try {
    await sendToGroupWithRetry(config.inspection.whatsappGroup, content, { tag: TAG });
  } catch (err) {
    logger.error(`${TAG} ${summary} failures=1 — ${err.message} (nothing marked sent; re-run the same job today to retry)`);
    throw err;
  }
  markSent(fresh.map((r) => r.submission_id));
  logger.info(`${TAG} ${summary} failures=0 — sent to "${config.inspection.whatsappGroup}"`);
  return { job: job.name, date: isoDate, found: found.length, sent: fresh.length, text };
}

module.exports = { runJob, deriveDateFromTripId, deriveType, JOBS };
