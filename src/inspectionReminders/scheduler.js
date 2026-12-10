const cron = require('node-cron');
const config = require('../config');
const logger = require('../utils/logger');
const { runJob } = require('./index');

function startInspectionRemindersScheduler() {
  const c = config.inspection;
  if (!c.whatsappGroup) {
    logger.info('[InspectionReminders] Disabled (set INSPECTION_WA_GROUP to the group name to enable) — not scheduling');
    return;
  }
  const jobs = [
    ['post-trip', c.morningCron],
    ['pre-trip', c.eveningCron],
  ];
  for (const [key, expr] of jobs) {
    if (!cron.validate(expr)) {
      logger.error(`[InspectionReminders] Invalid cron "${expr}" for ${key} — check .env; not scheduling anything`);
      return;
    }
  }
  for (const [key, expr] of jobs) {
    logger.info(`[InspectionReminders] ${key}: "${expr}" (${c.timezone}) -> "${c.whatsappGroup}"`);
    cron.schedule(
      expr,
      () => runJob(key).catch((err) => logger.error(`[InspectionReminders] ${key} failed: ${err.message}`)),
      { timezone: c.timezone }
    );
  }
}

module.exports = { startInspectionRemindersScheduler };
