// ---- tab 3: compare
const V = DATA.v5, VC = V.counts;
const DOW = (s, k) => dd(new Date(Date.parse(s) + k * 864e5).toISOString().slice(0, 10));
$('ruleday').textContent = `${DOW(DATA.day, -2)}, ${DOW(DATA.day, -4)} or ${DOW(DATA.day, -6)}`;
$('fza').textContent = `${M.fzArrived} today`;
$('fzm').textContent = `${M.fzMissed} today`;
const OURS = V.opBuses.concat(V.drivers);
const LEFTN = VC.left.arrived + VC.left.snoozed + VC.left.new;
$('cmp-h').textContent = `Our list: ${VC.covered} buses to call about tonight; FleetZen lists ${VC.fz}`;
$('cmp-figs').innerHTML = [
  [VC.fz, "FleetZen's Today's expectancy right now"],
  [VC.drivers, 'Our driver calls (1 bus each)'],
  [`${VC.opCalls} <small style="font-size:.5em;font-weight:600">calls</small>`, `Our operator calls, covering ${VC.opBuses} buses`],
  [VC.covered, `Our total buses (${VC.drivers} + ${VC.opBuses})`],
  [`${VC.fzCovered} / ${VC.fz}`, 'FleetZen buses also on our list'],
].map(([n, l]) => `<div><b>${n}</b><span>${l}</span></div>`).join('');
$('our-p').innerHTML = `<b>Our list</b> starts from FleetZen's ${VC.fz} buses plus every bus our model tracks (seen in the last 14 days): <b>${VC.start}</b> in all. There's no chance cut-off; only the leave-out rules remove buses. That leaves <b>${VC.covered}</b> buses. <b>${VC.fzCovered}</b> of FleetZen's ${VC.fz} are on our list, and ${VC.fz - VC.fzCovered} are left out by a rule.`;
$('cut-note').innerHTML = `<b>How our list is built (no cut-off)</b>
<div class="m" style="margin-top:6px">
<b>1. Start</b><span>FleetZen's ${VC.fz} + every bus seen in the last 14 days = <b>${VC.start}</b> (all of FleetZen's are already among them).</span>
<b>2. Arrived last night</b><span>− <b>${VC.left.arrived}</b>. It came on ${DOW(DATA.day, -1)}, or it missed only holiday nights since its last visit. It's running fine.</span>
<b>3. Snoozed by a reason</b><span>− <b>${VC.left.snoozed}</b>. A recorded reason (leave, halt, opposite route, weekly, coming tomorrow) still covers tonight.</span>
<b>4. New, first 5 days</b><span>− <b>${VC.left.new}</b>. Too new to know its rhythm.</span>
<b>5. Operator losing its fleet</b><span><b>${VC.opBuses}</b> buses belong to operators on our <b>callable list</b> that are losing most of their fleet or have stopped. Each goes under one <b>operator call</b> instead of a driver call. ${VC.droppedOpCalls ? `${VC.droppedOpCalls} other flagged operators are not on the callable list, so they get no operator call; <b>${VC.opBlockedBuses}</b> of their buses are driver calls instead, marked "operator call not allowed".` : ''}</span>
<b>6. Driver calls</b><span>The other <b>${VC.drivers}</b> buses each get a driver call, scored and ranked.</span>
<b>Total</b><span>${VC.start} − ${LEFTN} left out = <b>${VC.covered}</b> covered (${VC.opBuses} via operator calls + ${VC.drivers} driver calls).</span>
</div>
<p class="calc" style="margin:6px 0 0">Expectancy (${Math.round(M.total)}) is a separate number: the sum of every bus's chance. This list is about who to call, not who will come.</p>`;
const sc = (s) => `<b>${s}</b><div class="bar${s >= 60 ? ' c' : ''}" style="width:70px"><i style="width:${s}%"></i></div>`;
const fzLabel = (s) => s.replace(/last (\d\d)-(\d\d)\)/, (m, da, mo) => `last ${dd(`2026-${mo}-${da}`)})`);
const fzCell = (b) => b.fz ? `<span class="pill ${b.fz.startsWith('Arrived') ? 'hi' : 'lo'}">${esc(fzLabel(b.fz))}</span>` : 'Not listed';
const OPK = { losing_fleet: 'losing most of its fleet', lost_operator: 'has stopped sending buses' };
function plain(b) {
  if (b.out) return b.outWhy + '.';
  if (b.call === 'Operator call') return `Its operator ${OPK[b.opKind] || b.opKind}, so the bus is covered by one operator call.`;
  const odd = b.fz && b.fz.startsWith('Missed') && b.k < 4 && b.missed < 2 ? ' FleetZen marks it missed only because it checks every other day.' : '';
  return b.why + '.' + odd;
}
function maths(b) {
  const line = (k, v) => `<b>${k}</b><span>${v}</span>`;
  if (b.out) return `<div class="m">${line('Left out', esc(b.outWhy))}${line('Chance tonight', b.chance == null ? 'not tracked' : b.chance + '%')}</div>`;
  if (b.call === 'Operator call') return `<div class="m">${line('Operator call', esc(b.calc))}</div>`;
  const p = b.pts;
  return `<div class="m">${line('Priority', `regularity ${p.regularity} + missed ${p.loss} + follow-up ${p.followup} + freshness ${p.freshness} = ${p.regularity + p.loss + p.followup + p.freshness}`)}${line('Operator', p.operator)}${line('Urgency', `${p.regularity + p.loss + p.followup + p.freshness + p.operator} / 100`)}${line('Slot factor', `× ${(p.slot / 10).toFixed(2)} (${esc(b.tier)}, ${esc(b.time)})`)}${line('Score', `<b>${b.score}</b>`)}</div>`;
}
const callPill = (b) => b.out ? `<span class="pill hi">Left out</span>` : `<span class="pill ${b.call === 'Operator call' ? 'lo' : 'md'}">${b.call}</span>`;
const cmpHead = '<thead><tr><th>Bus</th><th>Operator</th><th>Usual time</th><th>Chance</th><th>On FleetZen as</th><th>Call</th><th style="width:28%">Reason</th><th style="width:32%">Maths</th></tr></thead>';
const cmpRow = (b) => `<tr>${td('Bus', `<b class="nw">${esc(b.bus)}</b>`)}${td('Operator', esc(b.opName))}${td('Usual time', esc(b.time), 'nw')}${td('Chance', pill(b.chance))}${td('On FleetZen as', fzCell(b))}${td('Call', callPill(b) + (b.score != null && !b.out ? `<div class="calc">score ${b.score}</div>` : ''))}${td('Reason', esc(plain(b)), 'wide')}${td('Maths', maths(b), 'wide')}</tr>`;
function paged(tableId, moreId, list, first) {
  let n = first;
  const draw = () => {
    $(tableId).innerHTML = cmpHead + '<tbody>' + list.slice(0, n).map(cmpRow).join('') + '</tbody>';
    $(moreId).innerHTML = list.length > n ? `<button type="button" class="pill md" style="border:0;cursor:pointer;padding:6px 14px">Show all ${list.length}</button> <span class="calc">showing ${n}</span>` : '';
    const btn = $(moreId).querySelector('button'); if (btn) btn.onclick = () => { n = list.length; draw(); };
  };
  draw();
}
const oursOnly = OURS.filter((b) => !b.fz).sort((a, b) => b.score - a.score);
const fzLeft = V.left.filter((b) => b.fz);
const bothL = OURS.filter((b) => b.fz).sort((a, b) => b.score - a.score);
$('ours-h').textContent = `${oursOnly.length} buses on our list that FleetZen is missing`;
paged('ours', 'ours-more', oursOnly, 30);
$('miss-h').textContent = `${fzLeft.length} buses on FleetZen's list that we leave out (${fzLeft.filter((b) => b.out === 'arrived').length} arrived last night, ${fzLeft.filter((b) => b.out === 'snoozed').length} snoozed, ${fzLeft.filter((b) => b.out === 'new').length} new)`;
paged('miss', 'miss-more', fzLeft, 100);
$('fzo-h').textContent = `${bothL.length} buses on both lists`;
$('fzo-p').innerHTML = `<details><summary>Show the ${bothL.length} buses</summary><div class="scroll" style="margin-top:8px"><table class="stack" id="bothT"></table></div><p id="both-more"></p></details>`;
paged('bothT', 'both-more', bothL, 40);

// ---- tab 4: call list
$('calls-h').textContent = `${V.operators.length + V.drivers.length} calls cover ${VC.covered} buses: ${V.operators.length} operator calls (${VC.opBuses} buses inside), then ${V.drivers.length} driver calls`;
const OPKIND = { lost_operator: 'Operator stopped sending buses', losing_fleet: 'Operator losing its buses', peak_shift: 'Operator\'s peak buses dropped', big_operator_declining: 'Big operator returning less' };
const head = '<thead><tr><th class="n">#</th><th>Bus</th><th>On FleetZen</th><th>Operator</th><th>Score</th><th style="width:38%">How the score was worked out</th><th>Why</th></tr></thead>';
const tick = (on) => on ? '<b style="color:var(--teal);font-size:18px" title="On the FleetZen list">✓</b>' : '<b style="color:var(--claret);font-size:18px" title="Not on the FleetZen list">✗</b>';
const fzOfBus = new Map(OURS.map((b) => [b.bus, !!b.fz]));
const opTick = (o) => { const n = o.covered.filter((b) => fzOfBus.get(b)).length; return o.covered.length ? `${tick(n > 0)}<div class="calc">${n} of ${o.covered.length}</div>` : tick(false); };
const opBusCell = (o) => o.covered.length ? `<b>${o.covered.length} bus${o.covered.length > 1 ? 'es' : ''}</b><div class="calc">${esc(o.covered.join(', '))}</div>` : (o.buses && o.buses.length ? `<span class="calc">${o.buses.length} stopped, none in the last 14 days</span>` : '–');
const chips = (b) => `<div class="chips"><span>Regularity ${b.pts.regularity}</span><span>Missed ${b.pts.loss}</span><span>Follow-up ${b.pts.followup}</span><span>Freshness ${b.pts.freshness}</span><span>Slot ×${(b.pts.slot / 10).toFixed(2)}</span><span>Operator ${b.pts.operator}</span></div>`;
$('callcats').innerHTML =
  `<h3>Operator calls (${V.operators.length})</h3><div class="scroll"><table class="stack">${head}<tbody>${V.operators.map((o, i) => `<tr>${td('#', i + 1, 'n')}${td('Bus', opBusCell(o))}${td('On FleetZen', opTick(o))}${td('Operator', `<b>${esc(o.opName)}</b>`)}${td('Score', sc(o.score))}${td('How the score was worked out', `<div class="calc">${esc(o.calc)}</div>`, 'wide')}${td('Why', `<span class="pill lo">${esc(OPKIND[o.kind] || o.kind)}</span><div>${esc(o.why)}</div>`, 'wide')}</tr>`).join('')}</tbody></table></div>` +
  `<h3>Driver calls (${V.drivers.length})</h3><div class="scroll"><table class="stack">${head}<tbody id="drv"></tbody></table></div><p id="drv-more"></p>`;
let dn = 60;
const drawDrv = () => {
  $('drv').innerHTML = V.drivers.slice(0, dn).map((b, i) => `<tr>${td('#', V.operators.length + i + 1, 'n')}${td('Bus', `<b class="nw">${esc(b.bus)}</b>`)}${td('On FleetZen', tick(!!b.fz))}${td('Operator', esc(b.opName))}${td('Score', sc(b.score))}${td('How the score was worked out', `${chips(b)}<div class="calc">${esc(b.calc)}</div>`, 'wide')}${td('Why', `${fzCell(b)}<div>${esc(plain(b))}</div>`, 'wide')}</tr>`).join('');
  $('drv-more').innerHTML = V.drivers.length > dn ? `<button type="button" class="pill md" style="border:0;cursor:pointer;padding:6px 14px">Show all ${V.drivers.length}</button> <span class="calc">showing the top ${dn}; the CSV has all of them</span>` : '';
  const btn = $('drv-more').querySelector('button'); if (btn) btn.onclick = () => { dn = V.drivers.length; drawDrv(); };
};
drawDrv();
const SW = V.slotWeights;
$('legend').innerHTML = '<tr><th>Part</th><th>What it measures</th><th>Points</th></tr>' + [
  ['1. Priority: regularity', 'Visits in the last 28 days', 'visits ÷ 14 × 30, max 30'],
  ['1. Priority: missed trips', 'Due trips missed in a row', '0 → 0, 1 → 8, 2 → 15, 3 → 22, 4+ → 30'],
  ['1. Priority: follow-up', 'Only once 2+ trips are missed', 'nobody asked / said coming but didn\'t / operator decision → 20; not reachable 3+ times → 15; reason over a week old → 10; fresh reason → 0'],
  ['1. Priority: freshness', 'How recently it stopped', 'not missing → 0; stopped within 7 days → 10; older → 5'],
  ['2. Slot factor (multiplies)', SW && SW.learned ? `When it usually arrives. The urgency is MULTIPLIED by this, so late-night buses stay below peak ones. Factor = the slot's sales per bus ÷ the best slot's, over the last  ${SW.days} sales days (${SW.from} to ${SW.to}). Recomputed every day.` : 'When it usually arrives. Not learned from sales yet, so default factors are used.',
    SW && SW.learned ? [['Peak', '8–10 PM'], ['Normal', '10 PM–12 AM'], ['Late', 'after 12 AM'], ['Early', 'before 8 PM']].map(([t, l]) => `${l} → <b>× ${(SW.weights[t] / 10).toFixed(2)}</b> (${SW.perTier[t].note.replace(' x 10', '')})`).join('; ')
      : '8–10 PM → × 1.0; 10 PM–12 AM or before 8 PM → × 0.6; after 12 AM → × 0.3'],
  ['3. Operator weight', 'Small operators matter more per bus', 'big six → 2; 10+ regular buses → 5; smaller → 10'],
  ['Score', 'Urgency × slot factor', '(priority parts + operator weight, max 100) × slot factor'],
].map((r) => `<tr><td><b>${r[0]}</b></td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('');
$('legend2').innerHTML = '<tr><th>Trigger</th><th>Score</th></tr>' + [
  ['Losing fleet: half or more of its regular buses stopped (its buses come here, not to driver calls)', 'share stopped × 50 + 6 per bus stopped (max 5) + freshness 10/5 + 3 per peak bus lost'],
  ['Lost operator: no bus for 15–42 days, came on 4+ days before', '50 + 2 per day it came + 10 if gone 21 days or less'],
  ['Peak shift: 8–10 PM buses fell to 75% or less of the weekly usual', 'buses lost per week × 8'],
  ['Big operator declining: due-day return rate fell 10+ points in 2 weeks', 'the drop in points'],
].map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('');
$('snz-h').textContent = `Left out today (${V.left.length})`;
$('snz').innerHTML = '<thead><tr><th>Bus</th><th>Operator</th><th>Rule</th><th>Detail</th></tr></thead><tbody>' + V.left.map((b) => `<tr>${td('Bus', esc(b.bus))}${td('Operator', esc(b.opName))}${td('Rule', `<span class="pill hi">${{ arrived: 'Arrived last night', snoozed: 'Snoozed', new: 'New, first 5 days' }[b.out]}</span>`)}${td('Detail', esc(b.outWhy), 'wide')}</tr>`).join('') + '</tbody>';
$('lostop-h').textContent = '';
$('lost-h').textContent = `Lost regular buses (${DATA.lost.length}): gone 15–42 days, win-back only`;
$('lost').innerHTML = '<thead><tr><th>Bus</th><th>Operator</th><th>Last seen</th><th class="n">Visit days (6 weeks)</th><th>Usual slot</th></tr></thead><tbody>' + DATA.lost.map((b) => `<tr>${td('Bus', esc(b.bus))}${td('Operator', esc(b.opName))}${td('Last seen', esc(dd(b.lastSeen)), 'nw')}${td('Visit days', b.visits42, 'n')}${td('Usual slot', esc(b.tier))}</tr>`).join('') + '</tbody>';

// ---- CSV
const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function buildCsv() {
  const h = ['#', 'Action', 'Category', 'Score', 'How the score was worked out', 'Operator', 'Bus', 'Buses', 'On FleetZen', 'Why'];
  let i = 0;
  const lines = V.operators.map((o) => [++i, 'Operator call', OPKIND[o.kind] || o.kind, o.score, o.calc, o.opName, o.covered.join(', '), o.covered.length, o.covered.length ? `${o.covered.filter((b) => fzOfBus.get(b)).length} of ${o.covered.length}` : 'No', o.why])
    .concat(V.drivers.map((b) => [++i, 'Call driver', b.missed >= 2 ? `Missed ${b.missed} trips` : b.missed === 1 ? 'Skipped 1 trip' : 'Not missing', b.score, b.calc, b.opName, b.bus, 1, b.fz ? 'Yes' : 'No', plain(b)]));
  return '\ufeff' + [h, ...lines].map((r) => r.map(cell).join(',')).join('\r\n');
}
(async () => {
  const downloads = await window.claude?.use?.('downloads');
  if (!downloads) return;
  const btn = $('csv'), msg = $('csv-msg');
  btn.hidden = false;
  btn.addEventListener('click', async () => {
    btn.disabled = true; msg.textContent = '';
    try {
      await downloads.save({ filename: `t44-call-list-${DATA.day}.csv`, data: buildCsv() });
      msg.textContent = 'Saved.';
    } catch (err) {
      if (err?.code === 'declined') msg.textContent = 'Not saved.';
      else if (err?.code === 'rate_limited') msg.textContent = 'A save is already open. Try again in a moment.';
      else { msg.textContent = 'Saving files isn\'t available here.'; btn.hidden = true; }
    } finally { btn.disabled = false; }
  });
})();

