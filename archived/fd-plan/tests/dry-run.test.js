/* node tests/dry-run.test.js review/index.html
   The review page's "Dry run" tab replays the generator's trace for each golden declaration.
   1. The recorded trace agrees with the golden flows and the rules: every rule appears once, in order; the flows each rule
      made are exactly the golden flows from that rule; step counts match; every machine check passed.
   2. The tab steps through every event of every declaration without errors, and the board, counters and controls are right. */
const fs = require('fs'), path = require('path'), { JSDOM, VirtualConsole } = require('jsdom');
const page = process.argv[2] || 'review/index.html';
const html = fs.readFileSync(page, 'utf8'), dataTxt = fs.readFileSync(path.join(path.dirname(page), 'review-data.json'), 'utf8'), D = JSON.parse(dataTxt);
let bad = 0; const say = (ok, m) => { console.log((ok ? 'PASS ' : 'FAIL ') + m); if (!ok) bad++; };

/* ---------- 1. the trace ---------- */
const GD = D.dry.filter(x => x.golden), EX = D.dry.filter(x => !x.golden);
say(GD.length === D.golden.length && GD.every((x, i) => x.id === D.golden[i].id) && EX.length === 1, `one trace per golden declaration (${GD.length}) plus the mistakes example`);
GD.forEach((x, i) => { const g = D.golden[i], id = g.id.split('-')[0];
  say(x.rules.map(r => r.id).join() === D.rules.map(r => r.id).join(), `${id}: all ${D.rules.length} rules tried, in the generator's order`);
  const made = x.rules.flatMap(r => r.targets.flatMap(t => t.flows.map(f => r.id + ' ' + f)));
  const gold = g.flows.map(f => f.rule + ' ' + f.id);
  say(made.join() === gold.join() && x.trace.map(f => f.id).join() === g.flows.map(f => f.id).join(), `${id}: the flows each rule made are exactly the ${gold.length} golden flows, in order`);
  say(x.trace.every(f => f.n === g.flows.find(q => q.id === f.id).steps.length) && x.totals.steps === g.flows.reduce((a, f) => a + f.steps.length, 0), `${id}: step counts match the golden flows (${x.totals.steps})`);
  say(x.checks.length === D.checks.length && x.checks.every(c => !c.fails), `${id}: all ${x.checks.length} machine checks ran and passed`);
  say(x.rules.every(r => r.targets.reduce((a, t) => a + t.flows.length, 0) ? /fired/.test(r.log) : !r.log), `${id}: every fired rule has its engine log line, no skipped rule has one`);
});

/* ---------- 2. the tab ---------- */
(async () => {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(String(e && (e.stack || e.message) || e)));
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, url: 'https://example.test/review/',
    beforeParse(w) { w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; w.fetch = async () => ({ ok: true, body: null, text: async () => dataTxt }); } });
  const w = dom.window, doc = w.document, sleep = ms => new Promise(r => setTimeout(r, ms)), $ = s => doc.querySelector(s), $$ = s => [...doc.querySelectorAll(s)];
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const change = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  await sleep(80); w.location.hash = 'dryrun'; await sleep(30);
  say($('#tabs a[aria-current=page]') && $('#tabs a[aria-current=page]').textContent === 'Dry run', 'the Dry run tab opens');
  say(/Validation/.test($('.drtabs [aria-pressed=true]').textContent), 'before running, the board shows Validation, the first board the run reaches');
  click($('[data-dbd="rule"]'));
  say(/Press/.test($('.drnow').textContent) && $$('.drboard .drtile.wait').length + $$('.drboard .drtile.next').length === D.rules.length, 'before running: a ready message and all rules waiting');
  /* step through every event of every declaration */
  let events = 0; const oddities = [];
  for (let i = 0; i < D.dry.length; i++) {
    change($('#drG'), String(i)); const x = D.dry[i], id = x.id.split('-')[0];
    const total = 2 + x.validate.length + 1 + x.facts.length + x.rules.length + x.trace.length + x.checks.length + 1;
    let n = 0, firedSeen = 0;
    while (!$('[data-dr=step]').disabled && n < total + 5) { click($('[data-dr=step]')); n++; events++;
      const t = $('.drnow').textContent;
      const ev = /Validate the declaration/.test(t) && /Event (\d+) of/.exec(t); if (ev) { const v = x.validate[+ev[1] - 3]; if (!v || !new RegExp({ ok: 'Passed\\.', w: 'Warning:', e: 'Failed:', na: 'Does not apply:' }[v.st]).test(t) || !/What it looked at/.test(t) || !v.seen.every(q => t.includes(q.path))) oddities.push(`${id} validation event ${ev[1]} has no reason or evidence`); }
      if (/Run a machine check/.test(t) && !(/Why/.test(t) && /What it is based on/.test(t))) oddities.push(`${id}: a machine check without its reason`);
      if (!t.trim() || /undefined|NaN|\[object/.test(t)) oddities.push(`${id} event ${n}: ${t.slice(0, 100)}`); }
    say(n === total, `${id}: Step walks all ${total} events (${n})`);
    const fired = x.rules.filter(r => r.targets.some(t => t.flows.length)).length;
    click($('[data-dbd="rule"]'));
    say($$('.drboard .drtile.fire').length === fired && $$('.drboard .drtile.skip').length === x.rules.length - fired, `${id}: board ends with ${fired} fired and ${x.rules.length - fired} skipped`);
    say(new RegExp(`${x.totals.flows}\\s*flows`).test($('.drcount').textContent) && new RegExp(`${x.totals.steps}\\s*steps`).test($('.drcount').textContent), `${id}: counters end at ${x.totals.flows} flows and ${x.totals.steps} steps`);
    say(/Done/.test($('.drnow').textContent) && $$('.drph li.done').length === 8, `${id}: all eight stages done`);
    click($('[data-dbd="val"]'));
    const st = { ok: 'fire', w: 'warnt', e: 'errt', na: 'skip' }, scopes = [...new Set(x.validate.map(v => v.scope))];
    say($$('.drboard .drtile').length === x.validate.length && x.validate.every((v, j) => $$('.drboard .drtile')[j].classList.contains(st[v.st])) && $$('.drgh').map(h => h.textContent).join() === scopes.join(),
      `${id}: the validation board lists all ${x.validate.length} checks with their status, grouped by ${scopes.join(', ')}`);
    for (const [k, n] of [['fact', x.facts.length], ['flow', x.trace.length], ['ck', x.checks.length]]) { click($(`[data-dbd="${k}"]`)); if ($$('.drboard .drtile').length !== n) oddities.push(`${id}: ${k} board has ${$$('.drboard .drtile').length} of ${n}`); }
  }
  say(!oddities.length && !errors.length, `${events} events rendered without errors${oddities.length || errors.length ? ': ' + [...oddities, ...errors].slice(0, 3).join(' | ') : ''}`);
  /* the mistakes example: errors and warnings with their reasons, and skipped schemes */
  { const ei = D.dry.findIndex(x => !x.golden), x = D.dry[ei]; change($('#drG'), String(ei)); click($('[data-dr=end]')); click($('[data-dbd="val"]'));
    const tiles = $$('.drboard .drtile');
    say($$('.drboard .drtile.errt').length === x.validate.filter(v => v.st === 'e').length && $$('.drboard .drtile.warnt').length === x.validate.filter(v => v.st === 'w').length, `mistakes example: ${x.validate.filter(v => v.st === 'e').length} errors and ${x.validate.filter(v => v.st === 'w').length} warnings shown on the board`);
    const e2 = x.validate.findIndex(v => v.scope === 'Scheme E-2' && v.st === 'e' && /paymentModesAccepted/.test(v.name)); click(tiles[e2]); let t = $('.drnow').textContent;
    say(/Failed: Booking needs at least one payment mode/.test(t) && /Scheme E-2 is skipped/.test(t) && /Scheme E-2\.capabilities\.paymentModesAccepted\s*\[\]/.test(t), 'a scheme error says why it failed, shows the empty list it looked at, and that the scheme is skipped');
    const p1 = x.validate.findIndex(v => v.scope === 'Participant' && v.st === 'e'); click($$('.drboard .drtile')[p1]); t = $('.drnow').textContent;
    say(/Failed:/.test(t) && /does not stop generation/.test(t) && /"address"/.test(t), 'a participant error says it does not stop generation, and shows the bad field value');
    const w1 = x.validate.findIndex(v => /vkycWindow is at most 2 business days/.test(v.name) && v.st === 'w'); click($$('.drboard .drtile')[w1]); t = $('.drnow').textContent;
    say(/Warning: vkycWindow P5D is in calendar time/.test(t) && /"P5D"/.test(t) && /Spec › SchemeCapabilities\.vkycWindow/.test(t), 'a warning gives its reason, the value P5D, and the spec text for vkycWindow');
    click($('[data-dr=end]')); t = $('.drnow').textContent;
    say(/Scheme E-1: declaration validation errors, no flows until fixed/.test(t) && !$('.drnow a[href^="#golden/"]'), 'the end of the mistakes run names the skipped schemes and links to no golden item');
  }
  /* rule details: click a fired and a skipped tile on G1 */
  change($('#drG'), '0'); click($('[data-dr=end]'));
  const x0 = D.dry[0], skip = x0.rules.find(r => !r.targets.some(t => t.flows.length)), r20 = x0.rules.find(r => r.id === 'R20');
  click($('[data-dbd="rule"]')); click($(`.drboard [data-de]:nth-child(${x0.rules.indexOf(skip) + 1})`)); let t = $('.drnow').textContent;
  say(/Skipped/.test(t) && t.includes(D.rules.find(r => r.id === skip.id).when), `a skipped rule (${skip.id}) shows "Skipped" and its condition`);
  click($(`.drboard [data-de]:nth-child(${x0.rules.indexOf(r20) + 1})`)); t = $('.drnow').textContent;
  say(/Fires: 3 flows/.test(t) && /Scheme S-1/.test(t) && /Scheme S-2/.test(t) && r20.targets.every(tg => tg.flows.every(f => t.includes(f))), 'R20 on G1 shows each scheme, the values it read, and its 3 flows');
  say(!!$('.drnow a[href="#variants"]'), 'R20 links on to the Booking variants tab');
  const e20 = +/Event (\d+) of/.exec($('.drnow').textContent)[1];
  say(/(\d+)\/52 rules tried/.exec($('.drcount').textContent)[1] === String(x0.rules.indexOf(r20) + 1) && $('.drboard .drtile.sel') && /R20/.test($('.drboard .drtile.sel').textContent), 'clicking a rule after the end goes back to that moment: counters rewind and the tile is marked');
  click($('[data-dr=back]')); say(+/Event (\d+) of/.exec($('.drnow').textContent)[1] === e20 - 1 && /R16/.test($('.drnow').textContent), 'Back goes one event earlier (R16)');
  doc.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); doc.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  say(/R21/.test($('.drnow').textContent), 'the → key steps forward (R20, then R21)');
  doc.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); say(/R20/.test($('.drnow').textContent), 'the ← key steps back');
  const r = $('#drR'); r.value = '5'; r.dispatchEvent(new w.Event('input', { bubbles: true }));
  say(/Event 5 of/.test($('.drnow').textContent) && /Validate the declaration/.test($('.drnow').textContent) && $('.drtabs [aria-pressed=true]').textContent.startsWith('Validation'), 'the timeline slider jumps to event 5, a validation check, and the board follows to Validation');
  click($('.drboard [data-de]:nth-child(2)')); say(/Event 4 of/.test($('.drnow').textContent), 'clicking a validation item goes to that check');
  click($('[data-dph]:not([data-dph="0"])'));
  const ph5 = $$('.drph [data-dph]')[5]; click(ph5); say(/Build a flow/.test($('.drnow').textContent) && $('.drtabs [aria-pressed=true]').textContent.startsWith('Flows'), 'clicking the stage "Build flows" goes to its first flow, board on Flows');
  /* controls */
  click($('[data-dr=restart]')); say(/Press/.test($('.drnow').textContent), 'Restart goes back to the start');
  click($('[data-dr=phase]')); say(/Read the declaration/.test($('.drnow').textContent), 'Next stage: the declaration');
  click($('[data-dr=phase]')); click($('[data-dr=phase]'));
  say(/Validate the declaration/.test($('.drnow').textContent), 'Next stage again: the spec, then the first validation check');
  let k = 0; while (!/Run a rule/.test($('.drnow').textContent) && k++ < 10) click($('[data-dr=phase]'));
  say(/Run a rule/.test($('.drnow').textContent) && /R01/.test($('.drnow').textContent), 'Next stage reaches the rules, starting at R01');
  click($('[data-dsp="2"]')); click($('[data-dr=play]')); await sleep(900);
  const tried = +(/(\d+)\/\d+ rules tried/.exec($('.drcount').textContent) || [])[1];
  say(tried > 2 && /Pause/.test($('[data-dr=play]').textContent), `Run plays on its own (fast: ${tried} rules tried after 0.9 s)`);
  click($('[data-dr=play]')); const at = $('.drcount').textContent; await sleep(400);
  say($('.drcount').textContent === at && /Resume/.test($('[data-dr=play]').textContent), 'Pause stops it');
  w.location.hash = 'overview'; await sleep(30); say(!!$('#main a[href="#dryrun"]'), 'the overview links to the dry run');
  w.location.hash = 'dryrun'; await sleep(30); const before = w.location.hash;
  doc.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'j', bubbles: true })); await sleep(20);
  say(w.location.hash === before, 'list keys do nothing on the tab');
  say(!errors.length, 'no script errors' + (errors.length ? ': ' + errors[0] : ''));
  console.log(bad ? `\n${bad} FAILED` : '\nALL PASS'); process.exit(bad ? 1 : 0);
})();
