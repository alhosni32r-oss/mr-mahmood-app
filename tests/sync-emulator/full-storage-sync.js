// Sync + real reads with NORMAL vs FULL localStorage (arg: normal|full). LOCAL emulators only, synthetic data. No production contact.
const fs=require('fs'),path=require('path'),http=require('http');
const {chromium}=require('/opt/npm-tools/node_modules/playwright');
const MODE=process.argv[2]==='full'?'full':'normal';const RES=[];const rec=(n,ok,d)=>{RES.push(ok);console.log((ok?'PASS ':'FAIL ')+n+' | '+d);};
const REPO='/home/claude/mr-mahmood-app',PORT=8902,BASE='http://127.0.0.1:'+PORT;
const bundle=fs.readFileSync('/home/claude/emu/shim/fb-all.js');
const srv=http.createServer((q,s)=>{let p=q.url.split('?')[0];
 if(p==='/__fb/all.js'){s.setHeader('content-type','text/javascript');s.setHeader('access-control-allow-origin','*');return s.end(bundle);}
 if(p==='/')p='/index.html';const f=path.join(REPO,p);if(!fs.existsSync(f)||fs.statSync(f).isDirectory()){s.statusCode=404;return s.end();}
 s.setHeader('content-type',p.endsWith('.html')?'text/html; charset=utf-8':'application/json');s.end(fs.readFileSync(f));});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function ctxNew(b){const c=await b.newContext({serviceWorkers:'block'});
 await c.route('**/*',r=>{const u=r.request().url();
  if(u.startsWith(BASE)||u.startsWith('http://127.0.0.1:8085')||u.startsWith('http://127.0.0.1:9099'))return r.continue();
  if(/gstatic\.com\/firebasejs\/12\.18\.0\/firebase-(app|auth|firestore)\.js/.test(u))return r.fulfill({contentType:'text/javascript',headers:{'access-control-allow-origin':'*'},body:`export * from "${BASE}/__fb/all.js";`});
  return r.abort();});return c;}
async function open(c){const p=await c.newPage();await p.goto(BASE+'/index.html');return p;}
async function signup(){const email='rd'+Date.now()+Math.floor(Math.random()*999)+'@example.test',pw='TestOnly-123456';
 const su=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password:pw,returnSecureToken:true})}).then(r=>r.json());return {email,pw,uid:su.localId};}
const cloudCount=async(uid,col)=>{const r=await fetch(`http://127.0.0.1:8085/v1/projects/mr-mahmood/databases/(default)/documents/users/${uid}/${col}?pageSize=500`,{headers:{Authorization:'Bearer owner'}}).then(r=>r.json());return (r.documents||[]).length;};
// make localStorage full (headroom = bytes left); like a phone whose 5 MB quota is used up
const fill=(p,headroom)=>p.evaluate(h=>{let n=0;const put=(k,v)=>{try{localStorage.setItem(k,v);return true}catch(e){return false}};
  let size=1<<20,i=0;while(size>=1){while(put('zz_fill_'+(i++),'x'.repeat(size))){n+=size;} i--; size=size>>1;}
  // free "headroom" characters
  if(h>0){const k='zz_fill_head';localStorage.removeItem('zz_fill_'+(i-1)); }
  let bytes=0;for(let j=0;j<localStorage.length;j++){const k=localStorage.key(j);bytes+=(k.length+localStorage.getItem(k).length)*2;}return bytes;},headroom);
const stats=p=>p.evaluate(()=>JSON.parse(JSON.stringify(window.__sbStats||{})));
async function scenario(){}

(async()=>{await new Promise(r=>srv.listen(PORT,'127.0.0.1',r));
 const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const u=await signup();
 const sc=await ctxNew(b);const sp=await open(sc);await sleep(2500);
 await sp.evaluate(async([e,pw])=>{await window.__fsModular.signInWithEmailAndPassword(cloudAuth,e,pw);},[u.email,u.pw]);await sleep(3500);
 await sp.evaluate(()=>{for(let i=1;i<=54;i++)trades.push({id:'rd-'+i,date:'2026-12-01',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl:i,updatedAt:Date.now()-i*3*864e5});syncActiveAccountTrades();
  for(let i=1;i<=5;i++)notes.push({id:'rn-'+i,title:'n'+i,text:'x',createdAt:1,updatedAt:Date.now()-i*3*864e5,images:[],files:[]});syncNotes();});
 await sleep(12000);console.log('seeded cloud trades',await cloudCount(u.uid,'trades'),'notes',await cloudCount(u.uid,'notes'));
 const c=await ctxNew(b);let p=await open(c);await sleep(2500);
 await p.evaluate(async([e,pw])=>{await window.__fsModular.signInWithEmailAndPassword(cloudAuth,e,pw);},[u.email,u.pw]);await sleep(8000);
 console.log('device B pulled trades',await p.evaluate(()=>accounts.flatMap(a=>a.trades).length));
 if(process.argv[2]==='full'){const fb=await fill(p,0);console.log('localStorage filled, bytes~',fb);}
 await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));await sleep(1500);await p.close();
 await sleep(130000);
 // a later, small change from the other device (moves the checkpoint past the bulk-written documents)
 await sp.evaluate(()=>{const i=trades.findIndex(t=>t.id==='rd-5');trades[i]={...trades[i],pl:999,updatedAt:Date.now()};syncActiveAccountTrades();});await sleep(8000);
 await sc.close();
 let prev={rtDocs:0};
 for(let k=1;k<=4;k++){
  p=await open(c);await sleep(9000);const s=await stats(p);
  const inc=await p.evaluate(()=>({cache:window.__fsCacheMode,reads:window.__incStats.reads,verifies:window.__incStats.verifies,mode:window.__incStats.mode.trades}));
  const pl=await p.evaluate(()=>(accounts.flatMap(a=>a.trades).find(t=>t.id==='rd-5')||{}).pl);
  { const realDocs=Object.values(inc.reads||{}).reduce((a,b)=>a+b,0);
    if(k>=2){ rec(`[${MODE}] open ${k}: edit made on another device arrived (pl=999)`, pl===999, 'pl='+pl); rec(`[${MODE}] open ${k}: real server reads <= 20 docs (incremental)`, realDocs<=20 && inc.mode==='incremental', 'docs='+realDocs+' mode='+inc.mode); rec(`[${MODE}] open ${k}: cache mode is ${MODE==='full'?'memory':'persistent'}`, inc.cache===(MODE==='full'?'memory':'persistent'), String(inc.cache)); } }
  console.log(`open ${k}: app-panel counter delta=${s.rtDocs-prev.rtDocs} listeners=${s.listeners} | REAL docs read by sync layer=${JSON.stringify(inc.reads)} count-queries=${inc.verifies} mode=${inc.mode} cache=${inc.cache} | edited trade seen pl=${pl}`);
  prev={rtDocs:s.rtDocs};await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));await sleep(1200);await p.close();}
 await b.close();srv.close();const bad=RES.filter(x=>!x).length;console.log(bad?'FAILED '+bad:'ALL PASS '+RES.length);process.exit(bad?1:0);})().catch(e=>{console.log('ERR',e.stack||e.message);process.exit(1)});
