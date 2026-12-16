/**
 * "Flix plan vs Terminal 44" (src/flixPlan/) — PREVIEW only: builds the report Excel
 * and writes it to data/flix_plan/preview/; sends nothing and marks nothing as sent.
 *
 *   npm run flix-plan:preview -- 2026-12-14                        -> uses the sheet stored in the DB
 *   npm run flix-plan:preview -- 2026-12-14 --sheet 14.12.2026.xlsx -> uses a local file (no DB)
 *   npm run flix-plan:preview                                      -> yesterday, from the DB
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { runOnce, makeReport } = require('../src/flixPlan');
const { yesterdayISTDateString } = require('../src/terminal44/dateFormat');

(async () => {
  try {
    const args = process.argv.slice(2);
    const i = args.indexOf('--sheet');
    const sheet = i >= 0 ? args.splice(i, 2)[1] : null;
    const date = args[0] || yesterdayISTDateString();
    const r = sheet ? await makeReport(date, fs.readFileSync(sheet)) : await runOnce({ dateOverride: date, preview: true });
    if (r.buffer) {
      const dir = path.join(__dirname, '..', 'data', 'flix_plan', 'preview');
      fs.mkdirSync(dir, { recursive: true });
      const out = path.join(dir, r.fileName);
      fs.writeFileSync(out, r.buffer);
      console.log(`\n${r.caption}\n\nExcel: ${out}\n`);
    } else {
      console.log(`\n${r.text || '(nothing to send)'}\n`);
    }
    process.exit(0);
  } catch (err) {
    console.error('[FlixPlan] Preview FAILED:', err.message);
    process.exit(1);
  }
})();
