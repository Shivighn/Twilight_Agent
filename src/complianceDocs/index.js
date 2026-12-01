/**
 * Compliance document expiry reminders.
 *
 *   10..4 days left  -> personal DM to Uday + Balaji          (10 AM)
 *    3..2 days left  -> personal DM to Uday + Balaji + Siva   (10 AM)
 *       1 day left   -> same 3 DMs + Twilight Ops group       (10 AM)
 *   expires today    -> Twilight Ops group (10 AM) + Hustlers group (5 PM)
 *   already expired  -> Hustlers group, every 2 hours 9 AM-9 PM
 *
 * Every scheduled run is first written to a queue on disk (pending.js), then
 * worked: it re-reads Supabase, builds its messages fresh and records each
 * recipient it reached. A run that cannot finish (WhatsApp disconnected,
 * database down, gateway restarted) stays queued and is retried every 5
 * minutes, oldest first, re-reading Supabase each time, so a document renewed
 * meanwhile is never reminded and nobody gets the same message twice.
 *
 * A document stops being reminded as soon as its expiry date is updated.
 */
const config = require('../config');
const logger = require('../utils/logger');
const db = require('../fleetIssues/db');
const pending = require('./pending');
const { sendToChat, resolveGroupJidByName } = require('../whatsapp/client');
const { buildPersonalMessage, buildOpsMessage, buildHustlersMessage } = require('./messageBuilder');

const TAG = '[ComplianceDocs]';
const HOUR_MS = 60 * 60 * 1000;

// ---- dates (all in IST) ----------------------------------------------------

/** Calendar date in IST as "YYYY-MM-DD" (en-CA formats as ISO). */
function istDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: config.complianceDocs.timezone }).format(date);
}

function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000);
}

/** Midnight IST at the end of `isoDate` — today's reminders are worthless after that. */
function endOfIstDay(isoDate) {
  return Date.parse(`${addDays(isoDate, 1)}T00:00:00+05:30`);
}

// ---- data ------------------------------------------------------------------

// Short names the team uses; anything not listed shows as e.g. "STATE_TAX" -> "STATE TAX".
const DOC_LABELS = {
  REGISTRATION_CERTIFICATE: 'RC',
  RC: 'RC',
  FITNESS_CERTIFICATE: 'FC',
  FITNESS: 'FC',
  FC: 'FC',
  AITP_PERMIT: 'AITP PERMIT',
  AITP_AUTHORISATION: 'AUTHORIZATION',
  AITP_AUTHORIZATION: 'AUTHORIZATION',
  AUTHORISATION: 'AUTHORIZATION',
  AUTHORIZATION: 'AUTHORIZATION',
  INSURANCE: 'Insurance',
  PERMIT: 'PERMIT',
};

function docLabel(raw) {
  const key = String(raw ?? 'DOCUMENT').trim().toUpperCase().replace(/[\s-]+/g, '_');
  return DOC_LABELS[key] || key.replace(/_/g, ' ');
}

function normPlate(v) {
  return String(v ?? '').replace(/\s+/g, '').toUpperCase();
}

/** Plates of vehicles whose status (e.g. "Accident") means: no reminders. Throws if the read fails. */
async function excludedVehicles() {
  const c = config.complianceDocs;
  if (!c.excludeStatuses.length) return new Set();
  const rows = await db.query(c.vehiclesTable, {
    select: `${c.vehiclesPlateColumn},${c.vehiclesStatusColumn}`,
    filters: { [c.vehiclesStatusColumn]: `in.(${c.excludeStatuses.map((s) => `"${s}"`).join(',')})` },
  });
  return new Set(rows.map((r) => normPlate(r[c.vehiclesPlateColumn])));
}

/**
 * Documents expiring in the next 10 days or expired within the lookback
 * window. A renewal adds a NEW row and leaves the old one, so only the
 * LATEST expiry per bus + document type counts — a renewed document's old
 * row must never keep alerting. Throws if the read fails.
 */
async function fetchDocs() {
  const c = config.complianceDocs;
  const today = istDate();
  // No upper date bound: a renewed row expiring far in the future must be
  // read, so it can supersede the old row that is about to expire.
  const [rows, skip] = await Promise.all([
    db.query(c.table, {
      select: [c.vehicleColumn, c.docTypeColumn, c.expiryColumn].join(','),
      filters: { [c.expiryColumn]: `gte.${addDays(today, -c.expiredLookbackDays)}` },
    }),
    excludedVehicles(),
  ]);

  const latest = new Map();
  for (const r of rows) {
    if (!r[c.expiryColumn] || !r[c.vehicleColumn]) continue;
    const vehicle = normPlate(r[c.vehicleColumn]);
    if (skip.has(vehicle)) continue; // e.g. bus in Accident status: no reminders
    // A date column comes back as "YYYY-MM-DD", a timestamp as ISO; both read as the IST date.
    const raw = String(r[c.expiryColumn]);
    const expiry = raw.length === 10 ? raw : istDate(new Date(raw));
    const docType = docLabel(r[c.docTypeColumn]);
    const key = `${vehicle}|${docType}`;
    const prev = latest.get(key);
    if (!prev || expiry > prev.expiry) latest.set(key, { vehicle, docType, expiry });
  }

  const lastDay = addDays(today, c.firstReminderDays);
  return [...latest.values()]
    .filter((d) => d.expiry <= lastDay)
    .map((d) => ({ ...d, daysLeft: daysBetween(today, d.expiry) }));
}

// ---- sending ---------------------------------------------------------------

const groupJidCache = {};

async function groupJid(name) {
  if (/@g\.us$/.test(name)) return name;
  if (!groupJidCache[name]) {
    groupJidCache[name] = await resolveGroupJidByName(name).catch(() => null);
    if (!groupJidCache[name]) logger.warn(`${TAG} No WhatsApp group named "${name}" (or WhatsApp not connected)`);
  }
  return groupJidCache[name];
}

/**
 * Sends one message. Returns 'sent', 'skip' (nothing a retry can fix, e.g. no
 * phone number configured) or 'failed' (retry later). While
 * COMPLIANCE_TEST_GROUP is set, everything goes to that group instead.
 */
async function deliver(msg) {
  const testGroup = config.complianceDocs.testGroup;
  let jid;
  const text = msg.text;
  if (testGroup) {
    jid = await groupJid(testGroup);
    // text = `🧪 TEST, meant for: ${msg.label}\n\n${text}`;
  } else if (msg.target.type === 'dm') {
    const digits = (msg.target.number || '').replace(/\D/g, '');
    if (!digits) {
      logger.error(`${TAG} No phone number configured for ${msg.label}; set it in .env`);
      return 'skip';
    }
    jid = `${digits}@s.whatsapp.net`;
  } else {
    jid = await groupJid(msg.target.group);
  }

  const content = msg.mentions?.length ? { text, mentions: msg.mentions } : { text };
  const result = jid ? await sendToChat(jid, content) : { success: false, error: 'chat_not_found' };
  if (result.success) {
    logger.info(`${TAG} Delivered to ${msg.label}`);
    return 'sent';
  }
  logger.warn(`${TAG} Not delivered to ${msg.label} (${result.error}); will retry`);
  return 'failed';
}

// ---- what each run sends ---------------------------------------------------

const RUN_TYPES = {
  // 10 AM: DMs (10..1 days) + Ops (expiring today or tomorrow)
  daily: { validFor: (today) => endOfIstDay(today), replace: false },
  // 5 PM: Hustlers, documents expiring today and STILL not renewed
  evening: { validFor: (today) => endOfIstDay(today), replace: false },
  // every 2 hours: Hustlers, already-expired documents. A newer one replaces an undelivered older one.
  expired: { validFor: () => Date.now() + 2 * HOUR_MS, replace: true },
};

/** Messages for one run type, built from fresh data. Each has a stable `id` so a retry never re-sends it. */
function buildMessages(type, docs) {
  const c = config.complianceDocs;
  const hustlers = (id, list) => ({ id, label: c.hustlersGroup, target: { type: 'group', group: c.hustlersGroup }, text: buildHustlersMessage(list) });
  const out = [];

  if (type === 'daily' && c.sendDms) {
    const people = [
      { id: 'uday', name: 'Uday', maxDays: c.firstReminderDays },
      { id: 'balaji', name: 'Balaji', maxDays: c.firstReminderDays },
      { id: 'siva', name: 'Siva', maxDays: 3 },
    ];
    for (const p of people) {
      const mine = docs.filter((d) => d.daysLeft >= 1 && d.daysLeft <= p.maxDays);
      if (mine.length) out.push({ id: p.id, label: `${p.name} (DM)`, target: { type: 'dm', number: c.contacts[p.id] }, text: buildPersonalMessage(p.name, mine) });
    }
  }
  if (type === 'daily') {
    // One Twilight Ops team message for everything due in the next 10 days
    // (today included), tagging Uday + Balaji, and Siva too when anything is
    // due within 3 days. Replaces the DMs, which WhatsApp kept failing to deliver.
    const upcoming = docs.filter((d) => d.daysLeft >= 0 && d.daysLeft <= c.firstReminderDays);
    if (upcoming.length) {
      const people = ['uday', 'balaji', ...(upcoming.some((d) => d.daysLeft <= 3) ? ['siva'] : [])];
      const tags = people.map((p) => String(c.contacts[p] || '').replace(/\D/g, '')).filter(Boolean);
      out.push({
        id: 'ops',
        label: c.opsGroup,
        target: { type: 'group', group: c.opsGroup },
        text: `${buildOpsMessage(upcoming)}\n\n${tags.map((n) => `@${n}`).join(' ')}`.trim(),
        mentions: tags.map((n) => `${n}@s.whatsapp.net`),
      });
    }
  }
  if (type === 'evening') {
    const today0 = docs.filter((d) => d.daysLeft === 0);
    if (today0.length) out.push(hustlers('hustlers-today', today0));
  }
  if (type === 'expired') {
    const expired = docs.filter((d) => d.daysLeft < 0);
    if (expired.length) out.push(hustlers('hustlers-expired', expired));
  }
  return out;
}

// ---- running the queue -----------------------------------------------------

/**
 * Re-reads Supabase and sends whatever this run has not delivered yet.
 * 'done' = removed from the queue; 'pending' = stays queued for retry.
 */
async function execute(run) {
  let docs;
  try {
    docs = await fetchDocs();
  } catch (err) {
    logger.error(`${TAG} ${run.key}: could not read Supabase (${err.message}); will retry`);
    return 'pending';
  }

  const done = new Set(run.done);
  const todo = buildMessages(run.type, docs).filter((m) => !done.has(m.id));
  let failed = 0;
  for (const msg of todo) {
    const r = await deliver(msg);
    if (r === 'failed') failed += 1;
    else done.add(msg.id);
  }

  if (failed) {
    pending.update(run.key, { done: [...done] });
    logger.warn(`${TAG} ${run.key}: ${failed} message(s) not delivered; will retry`);
    return 'pending';
  }
  pending.remove(run.key);
  logger.info(`${TAG} ${run.key}: complete (${docs.length} document(s) in range, ${todo.length} message(s) sent)`);
  return 'done';
}

let busy = false;

/**
 * Works through the queue oldest first. Stops at the first run that cannot
 * complete, so a later run never goes out before an earlier one.
 */
async function processQueue() {
  if (busy) return;
  busy = true;
  try {
    for (const run of pending.pruneStale().runs) {
      if ((await execute(run)) !== 'done') break;
    }
  } finally {
    busy = false;
  }
}

/** Scheduled trigger: queue the run (so it survives anything), then work the queue. */
async function trigger(type) {
  const today = istDate();
  const t = RUN_TYPES[type];
  const key = type === 'expired' ? 'expired' : `${type}:${today}`;
  pending.enqueue({ key, type, date: today, validUntil: t.validFor(today) }, { replace: t.replace });
  await processQueue();
  const left = pending.load().runs.length;
  return { status: left ? 'pending' : 'done', queued: left };
}

/** Every 5 minutes: retry whatever is still queued. Does nothing when the queue is empty. */
async function retryTick() {
  if (!pending.pruneStale().runs.length) return;
  logger.info(`${TAG} Retrying ${pending.load().runs.length} queued run(s)`);
  await processQueue();
}

const runDaily = () => trigger('daily');
const runEvening = () => trigger('evening');
const runExpired = () => trigger('expired');

module.exports = { runDaily, runEvening, runExpired, retryTick, fetchDocs, buildMessages, istDate, addDays, daysBetween };
