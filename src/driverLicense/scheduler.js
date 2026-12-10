const cron = require('node-cron');
const config = require('../config');
const logger = require('../utils/logger');
const { runOnce } = require('./index');

function startDriverLicenseScheduler() {
  const c = config.driverLicense;
  if (!c.enabled) {
    logger.info('[DriverLicense] Disabled (set DRIVER_LICENSE_ENABLED=true to enable) — not scheduling');
    return;
  }
  if (!cron.validate(c.cron)) {
    logger.error(`[DriverLicense] Invalid DRIVER_LICENSE_CRON "${c.cron}" — not scheduling`);
    return;
  }
  logger.info(`[DriverLicense] Scheduling weekly list "${c.cron}" (Asia/Kolkata) -> "${c.whatsappGroupId}"`);
  cron.schedule(
    c.cron,
    () => runOnce().catch((err) => logger.error(`[DriverLicense] Run failed: ${err.message}`, err)),
    { timezone: 'Asia/Kolkata' }
  );
}

module.exports = { startDriverLicenseScheduler };
