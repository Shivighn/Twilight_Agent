/**
 * Queue of scheduled runs that have not fully gone out yet, kept on disk so a
 * WhatsApp disconnect, a failed database read or a gateway restart never
 * loses one.
 *
 * A run stores only WHAT is due (e.g. "the 10 AM run of 2026-11-20") and
 * which recipients it already reached — never message text. Every retry
 * re-reads Supabase and rebuilds the messages, so a document renewed in the
 * meantime is never reminded, and a recipient is never messaged twice.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const FILE = path.join(config.storage.dir, 'compliance_pending.json');

function load() {
  try {
    const state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { runs: Array.isArray(state.runs) ? state.runs : [] };
  } catch {
    return { runs: [] };
  }
}

function save(state) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE); // atomic: a crash mid-write never corrupts the queue
}

/**
 * Add a run to the end of the queue. If a run with the same key is already
 * queued: `replace` = start it over (used for the 2-hourly expired post, where
 * the newest one supersedes an undelivered older one); otherwise keep the
 * existing one and its progress (e.g. the 10 AM run triggered twice).
 */
function enqueue(run, { replace = false } = {}) {
  const state = load();
  const i = state.runs.findIndex((r) => r.key === run.key);
  if (i >= 0 && !replace) return;
  if (i >= 0) state.runs.splice(i, 1);
  state.runs.push({ done: [], ...run });
  save(state);
}

function update(key, patch) {
  const state = load();
  const run = state.runs.find((r) => r.key === key);
  if (run) Object.assign(run, patch);
  save(state);
}

function remove(key) {
  const state = load();
  state.runs = state.runs.filter((r) => r.key !== key);
  save(state);
}

/** Drop runs past their `validUntil` (today's reminders at midnight, an expired post after 2 hours). */
function pruneStale(now = Date.now()) {
  const state = load();
  const fresh = state.runs.filter((r) => r.validUntil > now);
  if (fresh.length !== state.runs.length) save({ runs: fresh });
  return { runs: fresh };
}

module.exports = { load, enqueue, update, remove, pruneStale };
