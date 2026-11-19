/**
 * One format for every reminder (DMs, Twilight Ops, Hustlers):
 *
 *   *COMPLIANCE ALERT❗*
 *   *🟠 Document expiring in 2 days*
 *   *RC* - _AP39UX7896, KA01AQ7948_
 *   *AITP PERMIT* - _TG13T2614_
 *
 *   *🟡 Expiring in 6 days*
 *   *FC* - _AP39UX7896_
 *
 * Grouped by days left (closest to today first), then by document type,
 * buses comma-separated. Colour: 🔴 expired, 🟠 today..3 days, 🟡 4..10 days.
 */

// Document types in the order they are listed inside a day group; others follow alphabetically.
const TYPE_ORDER = ['RC', 'FC', 'Insurance', 'PERMIT', 'AITP PERMIT', 'AUTHORIZATION'];

function colour(daysLeft) {
  if (daysLeft < 0) return '🔴';
  if (daysLeft <= 3) return '🟠';
  return '🟡';
}

/** "expiring in 4 days" / "expiring TOMORROW" / "expiring TODAY" / "expired yesterday" / "expired 5 days ago" */
function when(daysLeft) {
  if (daysLeft > 1) return `expiring in ${daysLeft} days`;
  if (daysLeft === 1) return 'expiring TOMORROW';
  if (daysLeft === 0) return 'expiring TODAY';
  if (daysLeft === -1) return 'expired yesterday';
  return `expired ${-daysLeft} days ago`;
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function typeRank(t) {
  const i = TYPE_ORDER.indexOf(t);
  return i === -1 ? TYPE_ORDER.length : i;
}

function buildAlert(docs) {
  // Day groups, nearest to today first: today, then 1 day / 1 day ago, ...
  const byDay = new Map();
  for (const d of docs) {
    if (!byDay.has(d.daysLeft)) byDay.set(d.daysLeft, []);
    byDay.get(d.daysLeft).push(d);
  }
  const days = [...byDay.keys()].sort((a, b) => Math.abs(a) - Math.abs(b) || b - a);

  const sections = days.map((day, i) => {
    const header = `*${colour(day)} ${i === 0 ? `Document ${when(day)}` : capitalise(when(day))}*`;

    const byType = new Map();
    for (const d of byDay.get(day)) {
      if (!byType.has(d.docType)) byType.set(d.docType, new Set());
      byType.get(d.docType).add(d.vehicle);
    }
    const lines = [...byType.keys()]
      .sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b))
      .map((t) => `*${t}* - _${[...byType.get(t)].sort().join(', ')}_`);

    return [header, ...lines].join('\n');
  });

  return ['*COMPLIANCE ALERT❗*', sections.join('\n\n')].join('\n');
}

// Same format everywhere; which documents each audience gets is decided in index.js.
const buildPersonalMessage = (_name, docs) => buildAlert(docs);
const buildOpsMessage = (docs) => buildAlert(docs);
const buildHustlersMessage = (docs) => buildAlert(docs);

module.exports = { buildAlert, buildPersonalMessage, buildOpsMessage, buildHustlersMessage };
