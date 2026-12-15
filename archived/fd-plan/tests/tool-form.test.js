const {JSDOM,VirtualConsole}=require('jsdom');const fs=require('fs');
const errs=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errs.push(e.message));
const d=new JSDOM(fs.readFileSync(process.argv[2],'utf8'),{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc});
const w=d.window,doc=w.document,$=id=>doc.getElementById(id);
const pick=v=>{$('preset').value=v;$('preset').dispatchEvent(new w.Event('change'));};
const sum=()=>$('sum').textContent.replace(/\s+/g,' ');
for(const p of ['issuer2','inv']){pick(p);console.log(p,'fields asked:',[...doc.querySelectorAll('#form legend')].map(l=>l.textContent.split(' ').slice(0,4).join(' ')).join(' | '));console.log('  inputs:',[...doc.querySelectorAll('#form input[type=text],#form input[type=number]')].map(i=>i.dataset.p.replace(/^schemes\.\d\./,'')).join(', '));}
pick('issuer2');const fire=(el)=>el.dispatchEvent(new w.Event('change',{bubbles:true}));
const e=doc.querySelector('[data-p="schemes.0.capabilities.kycWaiverRule.existingRelationshipRequired"]');e.checked=true;fire(e);
const wf=[...doc.querySelectorAll('details.flow')].find(x=>x.textContent.includes('waived'));console.log('waived ETB chain:',wf.querySelector('.chain').textContent);
const ht=doc.querySelector('[data-p="schemes.1.prematureWithdrawal.minimumHoldingPeriod"]');ht.value='3';fire(ht);console.log('S-2 holding? ',$('json').value.includes('"duration": 3'));ht.value='';fire(ht);console.log('cleared:',!JSON.parse($('json').value).schemes[1].prematureWithdrawal);
const fc=doc.querySelector('[data-p="participant.capabilities.fieldConstraints"]');fc.value='Address.line9 | maxLength | 4';fire(fc);console.log('fc DV:',[...doc.querySelectorAll('#dv li')].map(l=>l.textContent));
console.log('errors',errs);
