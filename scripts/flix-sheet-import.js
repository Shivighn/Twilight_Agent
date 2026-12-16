/**
 * Load a Flix plan .xlsx by hand, the same way the WhatsApp intake does
 * (src/flixPlan/sheetIntake.js): data/flix_plan/sheets/<date>.xlsx + one row per date
 * in public.t44_flix_daily_report.
 *
 *   npm run flix-sheet:import -- "C:\path\to\sheet.xlsx"
 */
require('dotenv').config();
const fs = require('fs');
const { parseSheet, saveDays } = require('../src/flixPlan/sheetIntake');

(async () => {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) {
    console.error('Usage: npm run flix-sheet:import -- <file.xlsx>');
    process.exit(1);
  }
  try {
    const buffer = fs.readFileSync(file);
    const { plan, skipped } = await parseSheet(buffer);
    const saved = await saveDays(plan, buffer);
    console.log(`Saved: ${Object.entries(saved).map(([d, n]) => `${d} (${n} buses)`).join(', ') || 'nothing'}` +
      (skipped ? `; skipped ${skipped} row(s) with no date / line / vehicle` : ''));
    process.exit(0);
  } catch (err) {
    console.error(`Could not read ${file}: ${err.message}`);
    process.exit(1);
  }
})();
