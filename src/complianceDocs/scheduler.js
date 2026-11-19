const cron = require('node-cron');
const config = require('../config');
const logger = require('../utils/logger');
const { runDaily, runEvening, runExpired, retryTick } = require('./index');

/** "10:00" -> "0 10 * * *" */
function cronAt(hhmm) {
  const [hh, mm] = hhmm.split(':').map((n) => parseInt(n, 10));
  return `${mm} ${hh} * * *`;
}

function startComplianceDocsScheduler() {
  const c = config.complianceDocs;
  if (!c.enabled) {
    logger.info('[ComplianceDocs] Disabled (set COMPLIANCE_DOCS_ENABLED=true to enable) — not scheduling');
    return;
  }
  if (c.testGroup) {
    logger.warn(`[ComplianceDocs] TEST MODE — every reminder goes to "${c.testGroup}" (set COMPLIANCE_TEST_GROUP= empty to go live)`);
  } else {
    logger.info(`[ComplianceDocs] LIVE — DMs + "${c.opsGroup}" + "${c.hustlersGroup}"`);
  }

  const jobs = [
    ['Daily DMs/Ops/Hustlers', cronAt(c.dailyTime), runDaily],
    ['Expiry-day evening Hustlers', cronAt(c.eveningTime), runEvening],
    ['Expired Hustlers', c.expiredCron, runExpired],
    ['Retry queue', '*/5 * * * *', retryTick],
  ];
  for (const [name, expr] of jobs) {
    if (!cron.validate(expr)) {
      logger.error(`[ComplianceDocs] Invalid schedule for ${name}: "${expr}" — check .env; not scheduling anything`);
      return;
    }
  }
  for (const [name, expr, fn] of jobs) {
    logger.info(`[ComplianceDocs] ${name}: "${expr}" (${c.timezone})`);
    cron.schedule(expr, () => {
      fn().catch((err) => logger.error(`[ComplianceDocs] ${name} failed: ${err.message}`, err));
    }, { timezone: c.timezone });
  }
}

module.exports = { startComplianceDocsScheduler };
