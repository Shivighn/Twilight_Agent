const fs = require('fs');
let t = fs.readFileSync('expectancy_template.html', 'utf8');
const swap = (a, b, rep) => { const i = t.indexOf(a), j = t.indexOf(b, i); if (i < 0 || j < 0) throw new Error('marker ' + a); t = t.slice(0, i) + rep + t.slice(j); };

t = t.replace('<title>T44 Bus Expectancy</title>', '<title>T44 Call List 5 Dec</title>');

// ---------- HTML: tabs 3 and 4
swap('<section class="band" id="t-compare"', '</main>', `<section class="band" id="t-compare" hidden><div class="wrap">
  <h2 id="cmp-h"></h2>
  <div class="figs" id="cmp-figs" style="margin-bottom:18px"></div>
  <p><b>FleetZen's "Today's expectancy"</b> lists every bus seen on <span id="ruleday"></span>, counting each bus once. If its last visit among those days was 2 days ago, it shows as <b>Arrived 2d ago</b> (<span id="fza"></span>). Otherwise it shows as <b>Missed</b> (<span id="fzm"></span>). <b>Our model</b> gives every bus seen in the last 14 days its own chance of coming tonight.</p>
  <p id="our-p"></p>
  <div class="note" id="cut-note"></div>

  <h3 id="ours-h"></h3>
  <p>On our list, not on FleetZen's. These are mostly buses last seen 7–14 days ago, which FleetZen stops checking after 6 days. Each row gives the plain reason and the maths behind its score.</p>
  <div class="scroll"><table class="stack" id="ours"></table></div>
  <p id="ours-more"></p>

  <h3 id="miss-h"></h3>
  <p>FleetZen lists these, but one of the leave-out rules removes them from our list.</p>
  <div class="scroll"><table class="stack" id="miss"></table></div>
  <p id="miss-more"></p>

  <h3 id="fzo-h"></h3>
  <p id="fzo-p"></p>
</div></section>

<section class="band" id="t-calls" hidden><div class="wrap">
  <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;justify-content:space-between">
    <h2 id="calls-h" style="flex:1 1 420px"></h2>
    <div><button id="csv" type="button" hidden>Download full call list (CSV)</button><div id="csv-msg" class="calc" aria-live="polite"></div></div>
  </div>
  <p>Same logic as before. <b>Operator calls</b> come first: an operator losing most of its fleet (or one that has stopped) gets one call, and its buses are covered by that call. Peak-shift and big-operator-decline calls stay too. <b>Driver calls</b> are every other bus on our list, ranked by score (priority + slot + operator weight). There's no cut-off.</p>
  <div id="callcats"></div>
  <h3>How a driver-call score is built</h3>
  <div class="scroll"><table id="legend"></table></div>
  <h3>How an operator-call score is built</h3>
  <div class="scroll"><table id="legend2"></table></div>
  <h3 id="snz-h"></h3><div class="scroll"><table class="stack" id="snz"></table></div>
  <h3 id="lostop-h"></h3>
  <h3 id="lost-h"></h3><p>Regular buses gone 15 to 42 days, for a win-back call when there's time.</p>
  <details><summary>Show the list</summary><div class="scroll" style="margin-top:8px"><table class="stack" id="lost"></table></div></details>
</div></section>
`);

// ---------- step 6 text
t = t.replace(/  \['Build the call list and check itself'.*\n/, () => fs.readFileSync('step6_05.txt', 'utf8'));

// ---------- JS: tabs 3 and 4 + CSV
swap('// ---- tab 3: compare', '// ---- tabs', fs.readFileSync('v5_tabs_05.js', 'utf8'));
fs.writeFileSync('v5_template_05.html', t);

const v1 = JSON.parse(fs.readFileSync('exp_data_05.json', 'utf8'));
v1.watch = {}; v1.v5 = JSON.parse(fs.readFileSync('C:/Users/Angel/Documents/Intern_Twilight_Agent/BusExpectancyAgent/out/calllist-2026-12-05.json', 'utf8'));
const data = JSON.stringify(v1).replace(/<\//g, '<\\/');
const h = t.replace('__DATA__', () => data);
fs.writeFileSync('t44-call-list-2026-12-05.html', h);
const s = h.slice(h.lastIndexOf('<script>') + 8, h.lastIndexOf('</script>'));
new Function(s); console.log('ok', h.length);
