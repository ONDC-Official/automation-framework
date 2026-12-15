const {JSDOM,VirtualConsole}=require('jsdom');const fs=require('fs');
const errs=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errs.push(e.message));vc.on('error',e=>errs.push(String(e)));
const d=new JSDOM(fs.readFileSync(process.argv[2],'utf8'),{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc});
const w=d.window,doc=w.document,$=id=>doc.getElementById(id);
w.matchMedia=w.matchMedia||(()=>({matches:true}));
const sum=()=>$('sum').textContent.replace(/\s+/g,' ');
const pick=v=>{$('preset').value=v;$('preset').dispatchEvent(new w.Event('change'));};
for(const p of ['issuer2','issuer1','inv','invBook']){pick(p);
 const click=v=>doc.querySelector(`#views [data-v="${v}"]`).click();
 click('vBuild');const log=[...doc.querySelectorAll('#log li')].map(l=>l.textContent);
 console.log('\n##',p,sum());log.filter(l=>!/expand|Templates/.test(l.slice(0,30))||/R11/.test(l)).forEach(l=>console.log('  LOG',l.slice(0,230)));
 console.log('  expand lines',log.filter(l=>l.startsWith('Templates')).length,'| bad rows',doc.querySelectorAll('tr.badrow').length);
 click('vFlows');
 const rows=[...doc.querySelectorAll('table.steps tbody tr')];
 console.log('  step rows',rows.length,'| unknown sender',rows.filter(r=>r.cells[2].textContent==='?').length);
 const text=$('out').textContent;console.log('  stale literals:',['VIDEO_KYC ','SUCCESS','REFUNDED;','new to bank','HTTP 401','undefined','NaN','null'].filter(x=>text.includes(x)));
}
pick('issuer2');
const bk=[...doc.querySelectorAll('details.flow')].find(x=>x.textContent.includes('Booking S-1 / A'));
console.log('\nprov:',bk.querySelector('.prov').textContent);
console.log([...bk.querySelectorAll('tbody tr')].map(r=>[...r.cells].map(c=>c.textContent).join(' | ')).join('\n'));
const fr=[...doc.querySelectorAll('details.flow')].find(x=>x.textContent.includes('Address.line1 outside'));console.log('\nfield:',[...fr.querySelectorAll('tbody tr')].map(r=>[...r.cells].map(c=>c.textContent).join(' | ')).join('\n'));
bk.querySelector('[data-op="application.confirm"]').click();console.log('\nspec view hidden?',$('vSpec').hidden,'|',$('sd').textContent.slice(0,400));
doc.querySelector('[data-sch="Address"]').click();console.log('schema:',$('sd').textContent.slice(0,200));
doc.querySelector('#views [data-v="vFlows"]').click();bk.open=true;bk.querySelector('[data-tpl]').click();console.log('skeleton link opens Code',!$('vCode').hidden);
// live: change a scheme KYC and see rule count change
const before=sum();const cb=doc.querySelector('[data-p="schemes.1.capabilities.paymentModesAccepted"][value="NET_BANKING"]');cb.checked=true;cb.dispatchEvent(new w.Event('change',{bubbles:true}));console.log('live:',before,'=>',sum());
console.log('errors',errs);
