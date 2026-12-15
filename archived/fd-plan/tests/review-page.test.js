/* node tests/review-page.test.js review/index.html
   Loads the review page with its real data and a fake shared database, opens every item, signs everything
   off as a protocol engineer and a business reviewer, and checks the gates. */
const fs = require('fs'), path = require('path'), { JSDOM, VirtualConsole } = require('jsdom');
const file = process.argv[2] || 'review/index.html';
const html = fs.readFileSync(file, 'utf8'), dataTxt = fs.readFileSync(path.join(path.dirname(file), 'review-data.json'), 'utf8');
const errors = [], vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(String(e && (e.stack || e.message) || e))); vc.on('error', e => errors.push(String(e)));
let bad = 0; const say = (ok, m) => { console.log((ok ? 'PASS ' : 'FAIL ') + m); if (!ok) bad++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* a tiny in-memory stand-in for the db and user capabilities */
function fakeClaude(store, uid) {
  const subs = [];
  const snap = () => ({ metadata: { fromCache: false }, docs: Object.entries(store).map(([id, d]) => ({ id, data: () => JSON.parse(JSON.stringify(d)) })) });
  const db = { collection: () => ({ onSnapshot: (cb) => { subs.push(cb); setTimeout(() => cb(snap()), 0); } }),
    doc: p => ({ set: async d => { store[p.split('/')[1]] = JSON.parse(JSON.stringify(d)); subs.forEach(cb => setTimeout(() => cb(snap()), 0)); } }) };
  const user = { id: async () => uid, profiles: async ids => Object.fromEntries(ids.map(i => [i, { name: 'Reviewer ' + i }])) };
  return { use: async n => n === 'db' ? db : n === 'user' ? user : null };
}
async function open(store, uid) {
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, url: 'https://example.test/review/',
    beforeParse(w) { w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = function () {}; w.fetch = async () => ({ ok: true, body: null, text: async () => dataTxt }); if (store) w.claude = fakeClaude(store, uid); } });
  await sleep(60); return dom.window;
}
const go = async (w, h) => { w.location.hash = h; await sleep(20); };

(async () => {
  const D = JSON.parse(dataTxt);
  /* 1. read-only load (no claude): every section renders and every item opens */
  let w = await open(null);
  say(/of 4 gates passed/.test(w.document.getElementById('headline').textContent), 'headline shows the gate count: ' + w.document.getElementById('headline').textContent);
  say(w.document.querySelectorAll('.gate').length === 4, 'four gate tiles');
  const secs = { rules: D.rules.length, skeletons: D.skeletons.length, blocks: D.blocks.length, checks: D.checks.length, golden: D.golden.length, trace: D.trace.length, questions: D.open.length };
  const rowsOf = win => [...win.document.querySelectorAll('#rows a.row')].map(a => a.getAttribute('href').slice(1));
  for (const [s, n] of Object.entries(secs)) {
    await go(w, s); const hs = rowsOf(w);
    say(hs.length === n, `${s}: ${hs.length} of ${n} items listed`);
    say(/Start with/.test(w.document.getElementById('detail').textContent), `${s}: with nothing selected the detail offers where to start`);
    let empty = 0, flows = 0, lis = 0; const noWhat = [];
    for (const h of hs) { await go(w, h); const d = w.document.getElementById('detail');
      if (!d.querySelector('.body') || !d.querySelector('.body').innerHTML.trim() || !w.document.querySelector('#rows a.row[aria-current=true]')) empty++;
      const wt = d.querySelector('.what'); if (!wt || wt.textContent.trim().length < 25 || !d.querySelector('.kind')) noWhat.push(h);
      if (s === 'golden') { const fl = [...d.querySelectorAll('details.flow')]; fl.forEach(f => { f.open = true; f.dispatchEvent(new w.Event('toggle')); }); flows += fl.length; lis += d.querySelectorAll('.lane li').length; } }
    say(!empty, `${s}: every item opens in the detail pane and is marked in the list`);
    say(!noWhat.length, `${s}: every item says what it is and what it does` + (noWhat.length ? ': missing on ' + noWhat.slice(0, 5).join(', ') : ''));
    if (s === 'golden') { const steps = D.golden.reduce((a, g) => a + g.flows.reduce((b, f) => b + f.steps.length, 0), 0);
      say(flows === D.golden.reduce((a, g) => a + g.flows.length, 0) && lis === steps, `golden: ${flows} flows open to ${lis} lane steps (expected ${steps})`);
      const sides = [...w.document.querySelectorAll('.lane li')].map(l => l.className); say(sides.includes('L') && sides.includes('R') && sides.includes('C'), 'golden lanes place steps on the investor side, the issuer side and the workbench middle'); }
  }
  /* tabs show progress counts; prev/next and keys move through the list */
  say(/Rules\s*0\/52/.test(w.document.getElementById('tabs').textContent.replace(/\s+/g, ' ')), 'tabs show progress counts: ' + w.document.getElementById('tabs').textContent.replace(/\s+/g, ' ').trim().slice(0, 60));
  await go(w, 'rules/R03'); w.document.querySelector('[data-nav="1"]').click(); await sleep(20);
  say(w.location.hash === '#rules/R04', 'Next moves to the following rule (' + w.location.hash + ')');
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'k', bubbles: true })); await sleep(20);
  say(w.location.hash === '#rules/R03', 'the k key moves back (' + w.location.hash + ')');
  await go(w, 'overview'); say(/Machine check results/.test(w.document.getElementById('main').textContent), 'overview renders the test results');
  say(/Read-only/.test(w.document.getElementById('who').textContent), 'without claude.ai the page says it is read-only');
  /* search and cross links */
  await go(w, 'rules'); const qi = w.document.getElementById('q'); qi.value = 'R44'; qi.dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(10);
  say(rowsOf(w).includes('rules/R44'), 'search finds R44');
  await go(w, 'rules/R03'); const sk = [...w.document.querySelectorAll('#detail a')].find(a => /^#skeletons\//.test(a.getAttribute('href')));
  await go(w, sk.getAttribute('href').slice(1)); say(/^#skeletons\//.test(w.location.hash) && w.document.querySelector('#detail h2'), 'a rule links to its skeleton');

  /* how a flow is made: a walkthrough on any golden flow */
  await go(w, 'overview'); say([...w.document.querySelectorAll('#main a')].some(a => a.getAttribute('href') === '#how'), 'overview links to the walkthrough');
  await go(w, 'rules'); say([...w.document.querySelectorAll('#detail a')].some(a => a.getAttribute('href') === '#how'), 'the rules intro links to the walkthrough');
  await go(w, 'how'); const M = () => w.document.getElementById('main'), Q = s => M().querySelector(s), QA = s => [...M().querySelectorAll(s)];
  say(QA('.pipe [data-hs]').length === 6 && !/\d+\/\d+/.test([...w.document.querySelectorAll('#tabs a')].find(a => a.getAttribute('href') === '#how').textContent), 'walkthrough shows six stages and its tab carries no count');
  say(Q('#hwF option:checked').textContent === D.golden[0].flows.find(f => /booking\/A$/.test(f.id)).name && QA('.hwbox pre mark').length > 0, 'it opens on G1\'s booking flow with the fields the rule reads highlighted');
  const pick = async (id, v) => { const e = Q('#' + id); e.value = String(v); e.dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(2); };
  const stage = async i => { Q(`[data-hs="${i}"]`).click(); await sleep(1); };
  let hwBad = [], hwN = 0;
  for (let gi = 0; gi < D.golden.length; gi++) { await pick('hwG', gi);
    for (let fi = 0; fi < D.golden[gi].flows.length; fi++) { const f = D.golden[gi].flows[fi]; await pick('hwF', fi); hwN++; const why = [];
      await stage(1); if (!M().textContent.includes(f.why) || !M().textContent.includes(f.rule)) why.push('rule');
      await stage(2); const leaves = QA('.hwtree li.k').filter(li => !/^skeleton /.test(li.children[1].textContent)).flatMap(li => { const c = [...li.querySelectorAll('code')].pop().textContent, m = / ×(\d+)/.exec(li.textContent); return Array(m ? +m[1] : 1).fill(c); });
      if (JSON.stringify(leaves) !== JSON.stringify(f.blocks) || /could not be matched/.test(M().textContent)) why.push('skeleton');
      await stage(3); if (QA('.hwchain .hwblk').length !== f.blocks.length) why.push('blocks');
      await stage(5); if (QA('.lane li').length !== f.steps.length) why.push('lanes');
      if (why.length) hwBad.push(f.id + ':' + why.join('+')); } }
  say(hwN === D.golden.reduce((a, g) => a + g.flows.length, 0) && !hwBad.length, `walkthrough: all ${hwN} golden flows unfold to exactly their blocks, steps and lanes` + (hwBad.length ? ': ' + hwBad.slice(0, 5).join(', ') : ''));
  await pick('hwG', 0); await stage(3); const b2 = Q('.hwchain [data-hb="2"]'); const b2id = b2.querySelector('b').textContent; b2.click(); await sleep(2);
  const f0 = D.golden[0].flows.find(f => /booking\/A$/.test(f.id));
  say(Q('[data-hs="4"]').getAttribute('aria-current') === 'step' && Q('.hwstage .hwlab code').textContent === b2id && QA('.hwsteps').length === 2 && QA('.hwsteps')[1].children.length === f0.steps.filter(s => s.block === b2id).length, `clicking block ${b2id} opens its template beside its filled steps`);
  Q('[data-hn="1"]').click(); await sleep(1); const atLast = Q('[data-hs="5"]').getAttribute('aria-current') === 'step';
  Q('[data-hn="-1"]').click(); await sleep(1); say(atLast && Q('[data-hs="4"]').getAttribute('aria-current') === 'step', 'Next and Back move between stages');
  Q('[data-hq="r"]').click(); await sleep(1); say(D.golden[0].flows[+Q('#hwF').value].type === 'r', '"Try a refusal" picks a refusal flow');
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'j', bubbles: true })); await sleep(5); say(w.location.hash === '#how', 'list keys do nothing on the walkthrough');

  /* 2. sign-off with a fake shared store */
  const store = {};
  const signSecs = async (win, role, list) => {
    const sel = win.document.getElementById('role'); sel.value = role; sel.dispatchEvent(new win.Event('change')); await sleep(20);
    for (const s of list) { await go(win, s); win.document.querySelector('[data-f=all]').click();
      for (const h of rowsOf(win)) { await go(win, h); const b = win.document.querySelector('#detail [data-s=ok]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); }
      await sleep(30); }
  };
  const pe = await open(store, 'u1'); await sleep(30);
  say(!!pe.document.getElementById('role'), 'with claude.ai the role selector appears');
  await signSecs(pe, 'protocol', ['rules', 'skeletons', 'blocks', 'checks', 'golden', 'trace']); await sleep(50);
  const gateTxt = win => [...win.document.querySelectorAll('.gate')].map(g => g.classList.contains('pass') ? 'pass' : 'open');
  say(gateTxt(pe).join() === 'open,pass,pass,pass', 'protocol engineer alone: gates 2, 3 and 4 pass; gate 1 waits for the business team (' + gateTxt(pe).join() + ')');
  await go(pe, 'trace'); pe.document.querySelector('[data-f=mine]').click(); await sleep(10);
  say(rowsOf(pe).length === 0, 'Needs my review is empty for the protocol engineer once everything is approved');
  const bt = await open(store, 'u2'); await sleep(30);
  await signSecs(bt, 'business', ['checks', 'trace']); await sleep(50);
  say(gateTxt(bt).join() === 'pass,pass,pass,pass', 'with the business team: all four gates pass (' + gateTxt(bt).join() + ')');
  say(/All four gates passed/.test(bt.document.getElementById('headline').textContent), 'headline says verified');
  /* the a key approves and jumps to the next item left for that role */
  delete store.u2.items['trace:T05']; delete store.u2.items['trace:T09'];
  const bt2 = await open(store, 'u2'); await sleep(60); await go(bt2, 'trace/T05');
  bt2.document.dispatchEvent(new bt2.KeyboardEvent('keydown', { key: 'a', bubbles: true })); await sleep(40);
  say(bt2.location.hash === '#trace/T09' && store.u2.items['trace:T05'] && store.u2.items['trace:T05'].s === 'ok', 'the a key approves and goes to the next item left (' + bt2.location.hash + ')');
  await go(bt2, 'trace/T09'); bt2.document.querySelector('#detail [data-s=ok]').click(); await sleep(40);
  /* a needs-change mark reopens gate 1; it needs a comment */
  await go(bt2, 'checks/C01'); bt2.document.querySelector('#detail [data-s=change]').click(); await sleep(20);
  say(store.u2.items['check:C01'].s !== 'change', 'Needs change without a comment is refused');
  bt2.document.querySelector('#detail textarea').value = 'Quote does not support this.'; bt2.document.querySelector('#detail [data-s=change]').click(); await sleep(50);
  say(gateTxt(bt2)[0] === 'open' && bt2.document.querySelector('#rows a.row[aria-current=true] .ic.change'), 'a Needs change mark closes gate 1 again and shows on the row');
  /* open questions: a decision is saved */
  await go(bt2, 'questions/Q01'); bt2.document.querySelector('#detail textarea').value = 'Keep application.cancel.'; bt2.document.querySelector('[data-save-q]').click(); await sleep(40);
  say(store.u2.answers.Q01 && /Keep/.test(store.u2.answers.Q01.text), 'an open-question decision is saved');
  /* an approval on old content stops counting */
  bt2.document.querySelector('#detail'); await go(bt2, 'checks/C01'); bt2.document.querySelector('#detail [data-s=clear]').click(); await sleep(40);
  const k = Object.keys(store.u1.items)[0]; store.u1.items[k].h = 'deadbeef';
  const third = await open(store, 'u3'); await sleep(60);
  say(gateTxt(third)[0] === 'open', 'an approval given on an earlier version of an item no longer counts');
  say(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  console.log(bad ? `\n${bad} failing` : '\nAll passing'); process.exit(bad ? 1 : 0);
})();
