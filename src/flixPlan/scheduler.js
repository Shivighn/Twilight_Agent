const cron = require('node-cron');
const config = require('../config');
const logger = require('../utils/logger');
const { runOnce } = require('./index');

/** "09:00" -> "0 9 * * *" */
function cronAt(hhmm) {
  const [hh, mm] = hhmm.split(':').map((n) => parseInt(n, 10));
  return `${mm} ${hh} * * *`;
}

function startFlixPlanScheduler() {
  const c = config.flixPlan;
  if (!c.enabled) {
    logger.info('[FlixPlan] Disabled (set FLIX_PLAN_ENABLED=true to enable) — not scheduling');
    return;
  }
  const expr = cronAt(c.runTime);
  if (!cron.validate(expr)) {
    logger.error(`[FlixPlan] Invalid FLIX_PLAN_RUN_TIME "${c.runTime}" — not scheduling`);
    return;
  }
  logger.info(`[FlixPlan] Scheduling daily run at ${c.runTime} (Asia/Kolkata) — cron "${expr}" -> "${c.whatsappGroupId}"`);
  cron.schedule(
    expr,
    () => runOnce().catch((err) => logger.error(`[FlixPlan] Run failed: ${err.message}`)),
    { timezone: 'Asia/Kolkata' }
  );
}

module.exports = { startFlixPlanScheduler };
