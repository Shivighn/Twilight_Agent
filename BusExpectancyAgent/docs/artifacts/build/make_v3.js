const fs = require('fs');
let t = fs.readFileSync('expectancy_template.html', 'utf8');
const swap = (a, b, rep) => { const i = t.indexOf(a), j = t.indexOf(b, i); if (i < 0 || j < 0) throw new Error('marker ' + a); t = t.slice(0, i) + rep + t.slice(j); };

t = t.replace('<title>T44 Bus Expectancy</title>', '<title>T44 Watch List</title>');

// ---------- HTML: tabs 3 and 4
swap('<section class="band" id="t-compare"', '</main>', `<section class="band" id="t-compare" hidden><div class="wrap">
  <h2 id="cmp-h"></h2>
  <p><b>FleetZen's "Today's expectancy"</b> lists every bus seen on <span id="ruleday"></span>, counting each bus once. If its last visit among those days was 2 days ago, it shows as <b>Arrived 2d ago</b> (<span id="fza"></span>). Otherwise it shows as <b>Missed</b> (<span id="fzm"></span>). <b>Our model</b> gives every bus seen in the last 14 days its own chance of coming tonight.</p>
  <p id="our-p"></p>
  <div class="note" id="cut-note"></div>

  <h3 id="ours-h"></h3>
  <p>Our model expects these buses, and FleetZen lists them too. Each row gives the plain reason, then the maths behind the chance and the priority score.</p>
  <div class="scroll"><table class="stack" id="ours"></table></div>
  <p id="ours-more"></p>

  <h3 id="miss-h"></h3>
  <p>FleetZen expects these and our model gives them a lower chance. They're still targeted. Their low chance only makes them a higher priority to call.</p>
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
  <p>Every bus on tonight's target list is covered, either way. <b>Operator call</b>: the operator has 2 or more buses on the list, so one call to the operator covers all of them. <b>Driver call</b>: the bus is its operator's only one on the list. Each list runs from the highest priority down. The score only sets the order; it never removes a bus.</p>
  <div id="callcats"></div>
  <h3>How a driver-call score is built</h3>
  <div class="scroll"><table id="legend"></table></div>
  <h3>How an operator-call score is built</h3>
  <div class="scroll"><table id="legend2"></table></div>
  <h3 id="snz-h"></h3><div class="scroll"><table class="stack" id="snz"></table></div>
  <h3 id="lostop-h"></h3><p>The agent flagged these operators, but none of their buses are on tonight's target list. They've already stopped coming.</p><details><summary>Show the list</summary><div class="scroll" style="margin-top:8px"><table class="stack" id="lostop"></table></div></details>
  <h3 id="lost-h"></h3><p>Regular buses gone 15 to 42 days, for a win-back call when there's time. Not on tonight's target list.</p>
  <details><summary>Show the list</summary><div class="scroll" style="margin-top:8px"><table class="stack" id="lost"></table></div></details>
</div></section>
`);

// ---------- step 6 text
t = t.replace(/  \['Build the call list and check itself'.*\n/, () => fs.readFileSync('step6.txt', 'utf8'));

// ---------- JS: tabs 3 and 4 + CSV
t = t.replace('// ---- tab 2: flow', () => fs.readFileSync('v3_target.js', 'utf8') + '// ---- tab 2: flow');
swap('// ---- tab 3: compare', '// ---- tabs', fs.readFileSync('v3_tabs.js', 'utf8'));
fs.writeFileSync('v3_template.html', t);

const v1 = JSON.parse(fs.readFileSync('expectancy_data.json', 'utf8'));
v1.watch = JSON.parse(fs.readFileSync('v2_data.json', 'utf8'));
const data = JSON.stringify(v1).replace(/<\//g, '<\\/');
const h = t.replace('__DATA__', () => data);
fs.writeFileSync('t44-watch-list.html', h);
const s = h.slice(h.lastIndexOf('<script>') + 8, h.lastIndexOf('</script>'));
new Function(s); console.log('ok', h.length);
