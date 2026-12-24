// Sync scenarios against LOCAL emulators only. Synthetic data. No production contact.
const fs=require('fs'),path=require('path'),http=require('http');
const {chromium}=require('/opt/npm-tools/node_modules/playwright');
const REPO='/home/claude/mr-mahmood-app',PORT=8899,BASE='http://127.0.0.1:'+PORT;
const bundle=fs.readFileSync('/home/claude/emu/shim/fb-all.js');
const srv=http.createServer((q,s)=>{let p=q.url.split('?')[0];
 if(p==='/__fb/all.js'){s.setHeader('content-type','text/javascript');s.setHeader('access-control-allow-origin','*');return s.end(bundle);}
 if(p==='/')p='/index.html';const f=path.join(REPO,p);if(!fs.existsSync(f)||fs.statSync(f).isDirectory()){s.statusCode=404;return s.end();}
 s.setHeader('content-type',p.endsWith('.html')?'text/html; charset=utf-8':'application/json');s.end(fs.readFileSync(f));});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function device(b,{offsetMs=0}={}){const c=await b.newContext({serviceWorkers:'block'});
 await c.route('**/*',r=>{const u=r.request().url();
  if(u.startsWith(BASE)||u.startsWith('http://127.0.0.1:8085')||u.startsWith('http://127.0.0.1:9099'))return r.continue();
  if(/gstatic\.com\/firebasejs\/12\.18\.0\/firebase-(app|auth|firestore)\.js/.test(u))return r.fulfill({contentType:'text/javascript',headers:{'access-control-allow-origin':'*'},body:`export * from "${BASE}/__fb/all.js";`});
  return r.abort();});
 if(offsetMs)await c.addInitScript(o=>{const RD=Date,off=o;class D extends RD{constructor(...a){if(a.length)super(...a);else super(RD.now()+off);}static now(){return RD.now()+off;}}window.Date=D;},offsetMs);
 const p=await c.newPage();await p.goto(BASE+'/index.html');await sleep(2500);return {c,p};}
async function signIn(d,email,pw){await d.p.evaluate(async([e,pw])=>{await window.__fsModular.signInWithEmailAndPassword(cloudAuth,e,pw);},[email,pw]);await sleep(3500);}
const local=d=>d.p.evaluate(()=>accounts.flatMap(a=>a.trades).map(t=>t.id+':'+(t.pl)));
const cloud=async uid=>{const r=await fetch(`http://127.0.0.1:8085/v1/projects/mr-mahmood/databases/(default)/documents/users/${uid}/trades?pageSize=300`,{headers:{Authorization:'Bearer owner'}}).then(r=>r.json());return (r.documents||[]).map(x=>{const f=x.fields;return x.name.split('/').pop()+':'+(f.pl&&(f.pl.integerValue??f.pl.doubleValue))});};
const T=(id,pl,extra={})=>Object.assign({id,date:'2026-12-24',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl,updatedAt:(typeof nowSynced==='function'?nowSynced():Date.now())},extra);
const results=[];const rec=(n,ok,detail)=>{results.push({n,ok});console.log((ok?'PASS ':'FAIL ')+n+' | '+detail);};
(async()=>{await new Promise(r=>srv.listen(PORT,'127.0.0.1',r));
 const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 const email='syn'+Date.now()+'@example.test',pw='TestOnly-123456';
 const su=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password:pw,returnSecureToken:true})}).then(r=>r.json());const uid=su.localId;
 const A=await device(b);await signIn(A,email,pw);
 const posCloud=async uid=>{const r=await fetch(`http://127.0.0.1:8085/v1/projects/mr-mahmood/databases/(default)/documents/users/${uid}/positions?pageSize=50`,{headers:{Authorization:'Bearer owner'}}).then(r=>r.json());return (r.documents||[]).map(x=>x.name.split('/').pop()+':'+String(x.fields.unrealizedPL&&(x.fields.unrealizedPL.integerValue??x.fields.unrealizedPL.doubleValue)))};
 const posOf=d=>d.p.evaluate(()=>accounts.flatMap(a=>a.openPositions||[]).map(p=>p.id+':'+p.unrealizedPL));
 await A.p.evaluate(()=>{openPositions.push({id:'pos-1',pair:'EURUSD',direction:'buy',lot:0.1,entryPrice:1.1,unrealizedPL:5,updatedAt:nowSynced()});syncActiveAccountPositions();});await sleep(7000);
 rec('S9a position created on A reaches cloud',(await posCloud(uid)).includes('pos-1:5'),JSON.stringify(await posCloud(uid)));
 const B=await device(b);await signIn(B,email,pw);await sleep(5000);
 rec('S9b position arrives on fresh device B',(await posOf(B)).includes('pos-1:5'),JSON.stringify(await posOf(B)));
 await B.p.evaluate(()=>{const acc=accounts.find(a=>(a.openPositions||[]).some(p=>p.id==='pos-1'));if(acc.id!==activeAccountId)switchAccount(acc.id);const pos=openPositions.find(p=>p.id==='pos-1');pos.unrealizedPL=42;pos.updatedAt=Math.max(nowSynced(),(pos.updatedAt||0)+1);syncActiveAccountPositions();});
 await sleep(8000);
 rec('S9c position updated in place on B reaches cloud and A',(await posCloud(uid)).includes('pos-1:42')&&(await posOf(A)).includes('pos-1:42'),'cloud '+JSON.stringify(await posCloud(uid))+' A '+JSON.stringify(await posOf(A)));
 const toasts=[];await A.p.exposeFunction('__tt',m=>toasts.push(m));await A.p.evaluate(()=>{const o=window.showToast;window.showToast=function(m){try{__tt(String(m))}catch(e){}return o&&o.apply(this,arguments)};});
 await A.p.evaluate(()=>{trades.push({id:'ok-1',date:'2026-12-24',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl:1,updatedAt:nowSynced()});trades.push({id:'huge-1',date:'2026-12-24',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl:2,imageBefore:'x'.repeat(1100000),updatedAt:nowSynced()});trades.push({id:'ok-2',date:'2026-12-24',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl:3,updatedAt:nowSynced()});syncActiveAccountTrades();});await sleep(9000);
 const c10=await cloud(uid);rec('S10 oversized trade skipped, others still sync, user warned',c10.some(x=>x.startsWith('ok-1'))&&c10.some(x=>x.startsWith('ok-2'))&&!c10.some(x=>x.startsWith('huge-1'))&&toasts.some(m=>m.includes('كبير جداً')),JSON.stringify(c10.sort())+' toasts:'+toasts.filter(m=>m.includes('كبير')).length);
 console.log('SUMMARY',results.filter(r=>r.ok).length+'/'+results.length+' pass');
 await b.close();srv.close();})().catch(e=>{console.log('ERR',e.message);process.exit(1)});
