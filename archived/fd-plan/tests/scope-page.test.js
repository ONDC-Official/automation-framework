// Scope page: loads with no errors, every step renders and opens, the file filter works,
// and every existing-repo path it names exists in this repo.
// Usage: node fd-plan/tests/scope-page.test.js fd-plan/scope/index.html
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const file = process.argv[2] || path.join(__dirname, '../scope/index.html');
const root = path.resolve(__dirname, '../..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(e.message));
vc.on('error', e => errors.push(String(e)));
const dom = new JSDOM(fs.readFileSync(file, 'utf8'), { runScripts: 'dangerously', virtualConsole: vc, pretendToBeVisual: true,
  beforeParse(w) { w.matchMedia = () => ({ matches: false }); w.HTMLElement.prototype.scrollIntoView = () => {}; } });
const d = dom.window.document;
ok(errors.length === 0, 'script errors: ' + errors.join('; '));

const steps = d.querySelectorAll('details.s');
ok(steps.length === 10, 'ten steps, got ' + steps.length);
ok(d.querySelectorAll('#gt [data-go]').length === 10, 'ten grid rows');
d.querySelector('#gt [data-go="5"]').click();
ok(d.getElementById('s5').open, 'clicking grid row 5 opens step 5');

const rows = [...d.querySelectorAll('#tt .tr:not(.dir)')];
ok(rows.length > 80, 'file tree rows: ' + rows.length);
for (const s of steps) {
  const b = s.querySelector('[data-files]');
  if (!b) { ok(s.id === 's9', 'only step 9 has no files: ' + s.id); continue; }
  const n = +b.dataset.files, want = +b.textContent.match(/(\d+) files/)[1];
  b.click();
  const lit = [...d.querySelectorAll('#tt .tr:not(.dir):not(.dim)')].length;
  ok(lit === want, `step ${n}: ${lit} lit, button says ${want}`);
}
d.querySelector('#tc [data-st=""]').click();
ok(d.querySelectorAll('#tt .dim').length === 0, 'All clears the filter');

// every EDIT path in existing repos must exist; NEW must not exist yet
const groups = { 'automation-frontend/frontend': 'automation-frontend/frontend/', 'automation-frontend/backend': 'automation-frontend/backend/', 'automation-db': 'automation-db/', 'Framework root': '' };
for (const h of d.querySelectorAll('#ex h3')) {
  const key = Object.keys(groups).find(k => h.textContent.startsWith(k)); if (key === undefined) continue;
  const table = h.nextElementSibling.nextElementSibling;
  for (const tr of table.querySelectorAll('tbody tr')) {
    const p = tr.cells[0].textContent, kind = tr.cells[1].textContent;
    if (/[*·]/.test(p) || p.endsWith('/')) continue;
    const full = path.join(root, groups[key], p);
    if (kind === 'EDIT') ok(fs.existsSync(full), 'EDIT path exists: ' + full);
    if (kind === 'NEW') ok(!fs.existsSync(full), 'NEW path not there yet: ' + full);
  }
}
ok(/claude:search/.test(d.head.innerHTML), 'search meta present');
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
