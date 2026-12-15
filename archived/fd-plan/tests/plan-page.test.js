const {JSDOM,VirtualConsole}=require('jsdom');const fs=require('fs');
const errs=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errs.push(e.message));vc.on('error',e=>errs.push(String(e)));
const html=fs.readFileSync(process.argv[2],'utf8');
const d=new JSDOM(html,{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.matchMedia=()=>({matches:true});}});
const w=d.window,doc=w.document,$=id=>doc.getElementById(id);
setTimeout(()=>{
 const bs=[...$('pJs').querySelectorAll('button')];console.log('journeys',bs.map(b=>b.textContent).join(' | '));
 bs.forEach(b=>{b.click();});
 for(let i=0;i<30;i++)$('pNext').click();
 console.log('caption',$('pCap').textContent.slice(0,200));
 const fl=$('flows');console.log('flows links',[...fl.querySelectorAll('a')].map(a=>a.href));
 console.log('builder gone',!doc.querySelector('.builder'),!$('cap'));
 const t=doc.body.textContent;
 for(const bad of ['SUCCESS','VIDEO_KYC','401','investorType','70-character','payment fails, then refund','Payment fails, then refund'])if(html.includes(bad))console.log('BAD',bad);
 console.log('skeletons.yaml mentions',(html.match(/skeletons\.yaml/g)||[]).length);
 console.log('errors',errs);
},500);
