/**
 * Preview / one-off run of the compliance document reminders (src/complianceDocs/).
 *
 *   node scripts/run-compliance-docs-once.js preview   print exactly what each run would send
 *                                                      right now. Sends nothing.
 *   node scripts/run-compliance-docs-once.js daily     run the 10 AM job now
 *   node scripts/run-compliance-docs-once.js evening   run the 6 PM expiry-day job now
 *   node scripts/run-compliance-docs-once.js expired   run the 2-hourly expired job now
 *
 * daily/evening/expired only send from a process holding the live WhatsApp
 * connection, same caveat as the other *:run scripts.
 */
require('dotenv').config();
const config = require('../src/config');
const { runDaily, runEvening, runExpired, fetchDocs, buildMessages } = require('../src/complianceDocs');

(async () => {
  const mode = process.argv[2] || 'preview';
  try {
    if (mode === 'daily') console.log(await runDaily());
    else if (mode === 'evening') console.log(await runEvening());
    else if (mode === 'expired') console.log(await runExpired());
    else {
      const c = config.complianceDocs;
      const docs = await fetchDocs();
      console.log(`${docs.length} document(s) in range. ${c.testGroup ? `TEST MODE: all of this would go to "${c.testGroup}"` : 'LIVE: real recipients'}\n`);
      for (const [type, when] of [['daily', c.dailyTime], ['evening', c.eveningTime], ['expired', c.expiredCron]]) {
        for (const m of buildMessages(type, docs)) console.log(`===== ${type} run (${when}) -> ${m.label} =====\n${m.text}\n`);
      }
    }
    process.exit(0);
  } catch (err) {
    console.error(err.response?.data || err);
    process.exit(1);
  }
})();
