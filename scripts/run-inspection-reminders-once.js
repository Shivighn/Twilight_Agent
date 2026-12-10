/**
 * Inspection reminders (src/inspectionReminders/) — PREVIEW only.
 *
 *   npm run inspection:preview -- post-trip   -> the 12 PM message (yesterday's Post-Trip)
 *   npm run inspection:preview -- pre-trip    -> the 9:30 PM message (today's Pre-Trip)
 *
 * Prints the message; sends nothing and marks nothing as sent. Real sends need
 * the live WhatsApp connection, so they only happen from the gateway's schedule.
 */
require('dotenv').config();
const { runJob } = require('../src/inspectionReminders');

(async () => {
  const keys = process.argv[2] ? [process.argv[2]] : ['post-trip', 'pre-trip'];
  try {
    for (const key of keys) {
      const r = await runJob(key, { preview: true });
      console.log(`\n--- ${key} (${r.date}): ${r.found} pending ---\n${r.text || '(nothing new to send)'}\n`);
    }
    process.exit(0);
  } catch (err) {
    console.error('[InspectionReminders] Preview FAILED:', err.message);
    process.exit(1);
  }
})();
