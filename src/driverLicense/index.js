/**
 * Weekly driver licence expiry list (drivers table, main Supabase).
 *
 * One WhatsApp message to the ops group listing ACTIVE drivers whose
 * licence has already expired, or expires within the next N days (15).
 * Inactive / Resigned drivers are left out: they are not driving.
 */
const config = require('../config');
const logger = require('../utils/logger');
const db = require('../fleetIssues/db');
const { sendToGroupWithRetry } = require('../whatsapp/client');

const TAG = '[DriverLicense]';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const istDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const pretty = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

/** Active drivers whose licence expires on or before today + withinDays. */
async function fetchDrivers(today) {
  const { withinDays } = config.driverLicense;
  const rows = await db.query('drivers', {
    select: 'full_name,phone_number,license_number,license_expiry_date',
    filters: { status: 'eq.Active', license_expiry_date: `lte.${addDays(today, withinDays)}` },
    order: 'license_expiry_date.asc',
  });
  const expired = [];
  const soon = [];
  for (const r of rows) {
    const expiry = String(r.license_expiry_date).slice(0, 10);
    const d = { name: r.full_name, phone: r.phone_number, licence: r.license_number, expiry, days: daysBetween(today, expiry) };
    (d.days < 0 ? expired : soon).push(d);
  }
  return { expired, soon };
}

/** People to @tag: digits only, skipping anyone whose number isn't set. */
function tagNumbers() {
  return config.driverLicense.tags
    .map((t) => ({ ...t, digits: String(t.number).replace(/\D/g, '') }))
    .filter((t) => {
      if (!t.digits) logger.warn(`${TAG} No WhatsApp number for ${t.name} — not tagged`);
      return t.digits;
    });
}

function buildMessage(today, { expired, soon }, tags = []) {
  const { withinDays } = config.driverLicense;
  const line = (d, i, when) => `${i + 1}. ${d.name}${d.phone ? ` (${d.phone})` : ''}: ${pretty(d.expiry)}, ${when}`;
  const out = ['🚨 *Following Active drivers License is expiring soon*'];
  if (expired.length) {
    out.push('', `*Expired (${expired.length})*`);
    expired.forEach((d, i) => out.push(line(d, i, `${-d.days} day${d.days === -1 ? '' : 's'} ago`)));
  }
  if (soon.length) {
    out.push('', `*Expiring in the next ${withinDays} days (${soon.length})*`);
    soon.forEach((d, i) => out.push(line(d, i, d.days === 0 ? 'today' : `in ${d.days} day${d.days === 1 ? '' : 's'}`)));
  }
  out.push('', 'Please get these renewed and update the expiry date in FleetZen.');
  if (tags.length) out.push('', tags.map((t) => `@${t.digits}`).join(' '));
  return out.join('\n');
}

/** Build the message; send it unless `preview`. Nothing due -> nothing sent. */
async function runOnce({ preview = false } = {}) {
  const today = istDate();
  const lists = await fetchDrivers(today);
  logger.info(`${TAG} ${lists.expired.length} expired, ${lists.soon.length} expiring soon`);
  if (!lists.expired.length && !lists.soon.length) {
    logger.info(`${TAG} No active driver's licence is expired or due — nothing sent`);
    return { text: '(nothing to send this week)', sent: false, ...lists };
  }
  const tags = tagNumbers();
  const text = buildMessage(today, lists, tags);
  if (preview) return { text, ...lists };
  const group = config.driverLicense.whatsappGroupId;
  const content = tags.length ? { text, mentions: tags.map((t) => `${t.digits}@s.whatsapp.net`) } : { text };
  await sendToGroupWithRetry(group, content, { tag: TAG });
  logger.info(`${TAG} Sent to "${group}"`);
  return { sent: true, expired: lists.expired.length, soon: lists.soon.length };
}

module.exports = { runOnce, buildMessage };
