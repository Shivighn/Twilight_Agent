/**
 * Weekly driver licence expiry list (src/driverLicense/).
 *
 *   npm run driver-license:preview   -> prints the message, sends nothing
 *
 * Sending needs the live WhatsApp connection, so a real send only happens
 * from the gateway's own schedule (DRIVER_LICENSE_CRON).
 */
require('dotenv').config();
const { runOnce } = require('../src/driverLicense');

(async () => {
  try {
    const r = await runOnce({ preview: true });
    console.log(`\n${r.text}\n`);
    process.exit(0);
  } catch (err) {
    console.error('[DriverLicense] Preview FAILED:', err.message);
    process.exit(1);
  }
})();
