/**
 * "Flix plan vs Terminal 44" (src/flixPlan/) — PREVIEW only.
 *
 *   npm run flix-plan:preview -- 2026-12-09    -> that day's message
 *   npm run flix-plan:preview                  -> yesterday's message
 *
 * Prints the message; sends nothing and marks nothing as sent.
 */
require('dotenv').config();
const { runOnce } = require('../src/flixPlan');

(async () => {
  try {
    const r = await runOnce({ dateOverride: process.argv[2], preview: true });
    console.log(`\n${r.text || '(nothing to send)'}\n`);
    process.exit(0);
  } catch (err) {
    console.error('[FlixPlan] Preview FAILED:', err.message);
    process.exit(1);
  }
})();
