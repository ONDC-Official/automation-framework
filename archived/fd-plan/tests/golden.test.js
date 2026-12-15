/* Golden flows: the signed-off output of the flow generator for a small set of declarations.
   node tests/golden.test.js flowgen/index.html            compare with tests/golden/*.json; exit 1 on any difference
   node tests/golden.test.js flowgen/index.html --update   rewrite the golden files (only after the change is reviewed)
   It also fails if the golden set stops covering every rule, skeleton, block and both sides of every conditional item. */
const fs = require('fs'), path = require('path'), L = require('./golden-lib.js');
const file = process.argv[2] || 'flowgen/index.html', update = process.argv.includes('--update');
const dir = path.join(__dirname, 'golden');
const fd = L.loadTool(file), R = L.runGoldens(fd), cov = L.coverage(fd, R);
let bad = 0;
const say = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) bad++; };

/* 1. coverage of the golden set */
say(!cov.rulesNotFired.length, `every rule fires in some golden declaration${cov.rulesNotFired.length ? ': not fired ' + cov.rulesNotFired.join(', ') : ''}`);
say(!cov.skeletonsUnused.length, `every skeleton is used${cov.skeletonsUnused.length ? ': unused ' + cov.skeletonsUnused.join(', ') : ''}`);
say(!cov.blocksUnused.length, `every block is used${cov.blocksUnused.length ? ': unused ' + cov.blocksUnused.join(', ') : ''}`);
say(!cov.branchesOneWay.length, `every conditional item runs both ways (${cov.conds.length} items)${cov.branchesOneWay.length ? ': one way ' + cov.branchesOneWay.map(b => b.key).join(', ') : ''}`);
R.forEach(({ G, g }) => say(!g.dv.length, `${G.id}: declaration validates with no error or warning${g.dv.length ? ': ' + g.dv.map(x => x.msg).join('; ') : ''}`));

/* 2. compare or write */
const stepTxt = s => `${s.who} | ${s.msg} | ${s.mode} | ${s.exp}`;
if (update) fs.mkdirSync(dir, { recursive: true });
let changed = 0;
R.forEach(({ G, g }) => {
  const rec = { id: G.id, title: G.title, why: G.why, declaration: G.decl, flows: g.F.map(L.flowRecord) };
  const fp = path.join(dir, G.id + '.json');
  if (update) { fs.writeFileSync(fp, JSON.stringify(rec, null, 1) + '\n'); console.log(`WROTE ${path.relative(process.cwd(), fp)} (${rec.flows.length} flows)`); return; }
  if (!fs.existsSync(fp)) { say(false, `${G.id}: no golden file; run with --update after review`); return; }
  const old = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const om = new Map(old.flows.map(f => [f.id, f])), nm = new Map(rec.flows.map(f => [f.id, f]));
  const added = [...nm.keys()].filter(k => !om.has(k)), removed = [...om.keys()].filter(k => !nm.has(k));
  const diff = [...nm.keys()].filter(k => om.has(k) && JSON.stringify(om.get(k)) !== JSON.stringify(nm.get(k)));
  const declSame = JSON.stringify(old.declaration) === JSON.stringify(rec.declaration);
  if (!added.length && !removed.length && !diff.length && declSame) { say(true, `${G.id}: ${rec.flows.length} flows identical to the golden file`); return; }
  changed++;
  say(false, `${G.id}: differs from the golden file`);
  if (!declSame) console.log('   declaration changed');
  added.forEach(k => console.log(`   + ${k}  ${nm.get(k).name}`));
  removed.forEach(k => console.log(`   - ${k}  ${om.get(k).name}`));
  diff.forEach(k => {
    const a = om.get(k), b = nm.get(k); console.log(`   ~ ${k}`);
    ['name', 'why', 'type', 'rule', 'tpl'].forEach(f => { if (a[f] !== b[f]) console.log(`       ${f}: "${a[f]}" → "${b[f]}"`); });
    const n = Math.max(a.steps.length, b.steps.length);
    for (let i = 0; i < n; i++) { const x = a.steps[i], y = b.steps[i];
      if (!x) console.log(`       + step ${i + 1}: ${stepTxt(y)}`); else if (!y) console.log(`       - step ${i + 1}: ${stepTxt(x)}`);
      else if (stepTxt(x) !== stepTxt(y)) console.log(`       step ${i + 1}:\n         was ${stepTxt(x)}\n         now ${stepTxt(y)}`); }
  });
});
if (!update) console.log(changed ? `\n${changed} golden declaration(s) changed. Review the diff; if it is intended, get it signed off, then run with --update.` : '\nGolden flows unchanged.');
console.log(bad ? `\n${bad} failing` : '\nAll passing');
process.exit(bad ? 1 : 0);
