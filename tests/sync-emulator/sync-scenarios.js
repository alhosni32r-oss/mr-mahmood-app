// Sync scenarios against LOCAL emulators only. Synthetic data. No production contact.
const fs=require('fs'),path=require('path'),http=require('http');
const {chromium}=require('/opt/npm-tools/node_modules/playwright');
const REPO='/home/claude/mr-mahmood-app',PORT=8896,BASE='http://127.0.0.1:'+PORT;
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
 // S1 push
 await A.p.evaluate(()=>{for(let i=1;i<=3;i++)trades.push({id:'syn-'+i,date:'2026-12-24',pair:'EURUSD',direction:'buy',lot:0.1,result:'win',pl:i,updatedAt:Date.now()});syncActiveAccountTrades();});
 await sleep(7000);let cl=await cloud(uid);
 rec('S1 device A pushes 3 trades to cloud',cl.length===3,JSON.stringify(cl.sort()));
 // S2 fresh device B pulls
 const B=await device(b);await signIn(B,email,pw);await sleep(5000);
 let lb=await local(B);rec('S2 fresh device B receives them',lb.length===3,JSON.stringify(lb.sort()));
 // S3 B adds, A receives
 await B.p.evaluate(T=>{trades.push(eval('('+T+')')('syn-4',4));syncActiveAccountTrades();},T.toString());
 await sleep(7000);let la=await local(A);rec('S3 trade added on B reaches A and cloud',la.length===4&&(await cloud(uid)).length===4,JSON.stringify(la.sort()));
 // S4 delete on A propagates, no resurrection after B reload
 await A.p.evaluate(()=>{trades=trades.filter(t=>t.id!=='syn-2');saveTradesToStorage();syncActiveAccountTrades();deleteFromCloud('trades','syn-2');});
 await sleep(7000);lb=await local(B);const c4=await cloud(uid);
 rec('S4 delete on A removes it in cloud and on B',!c4.some(x=>x.startsWith('syn-2'))&&!lb.some(x=>x.startsWith('syn-2')),'cloud '+JSON.stringify(c4.sort())+' B '+JSON.stringify(lb.sort()));
 await B.p.reload();await sleep(6000);lb=await local(B);rec('S4b deleted trade does NOT come back on B after reload',!lb.some(x=>x.startsWith('syn-2')),JSON.stringify(lb.sort()));
 // S5 offline edit then reconnect
 await A.c.setOffline(true);await A.p.evaluate(T=>{trades.push(eval('('+T+')')('syn-off',50));syncActiveAccountTrades();},T.toString());await sleep(1500);await A.c.setOffline(false);await sleep(9000);
 rec('S5 trade added offline on A syncs after reconnect',(await cloud(uid)).some(x=>x.startsWith('syn-off')),JSON.stringify((await cloud(uid)).sort()));
 // S6 conflict: both edit syn-1 while apart (B offline), B edits LATER in real time
 await B.c.setOffline(true);
 await A.p.evaluate(()=>{const acc=accounts.find(a=>(a.trades||[]).some(t=>t.id==='syn-1'));if(acc.id!==activeAccountId)switchAccount(acc.id);const i=trades.findIndex(t=>t.id==='syn-1');trades[i]={...trades[i],pl:111,updatedAt:Date.now()};syncActiveAccountTrades();});await sleep(5000);
 await B.p.evaluate(()=>{const acc=accounts.find(a=>(a.trades||[]).some(t=>t.id==='syn-1'));if(acc.id!==activeAccountId)switchAccount(acc.id);const i=trades.findIndex(t=>t.id==='syn-1');trades[i]={...trades[i],pl:222,updatedAt:Date.now()};syncActiveAccountTrades();});await sleep(1500);
 await B.c.setOffline(false);await sleep(9000);
 const c6=(await cloud(uid)).find(x=>x.startsWith('syn-1:'));const a6=(await local(A)).find(x=>x.startsWith('syn-1:'));const b6=(await local(B)).find(x=>x.startsWith('syn-1:'));
 rec('S6 conflict (B edited later) converges to the later edit',c6==='syn-1:222'&&a6===b6&&a6==='syn-1:222','cloud '+c6+' A '+a6+' B '+b6);
 const brA=await A.p.evaluate(async()=>(await window.__sbMirror.branches()).map(b=>b.source+':'+b.lost.map(l=>l.id+'='+l.rec.pl+'@'+l.rec.updatedAt).join(',')));const brB=await B.p.evaluate(async()=>(await window.__sbMirror.branches()).map(b=>b.source+':'+b.lost.map(l=>l.id+'='+l.rec.pl+'@'+l.rec.updatedAt).join(',')));console.log('   S6 branches A',JSON.stringify(brA),'B',JSON.stringify(brB));
 await A.c.close();await B.c.close();
 // S7 clock skew: device with clock 1h AHEAD edits first; device with correct clock edits later
 const email2='syn2'+Date.now()+'@example.test';const su2=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:email2,password:pw,returnSecureToken:true})}).then(r=>r.json());
 const C=await device(b,{offsetMs:3600000});await signIn(C,email2,pw);
 await C.p.evaluate(T=>{trades.push(eval('('+T+')')('skew-1',1));syncActiveAccountTrades();},T.toString());await sleep(6000);
 const D=await device(b);await signIn(D,email2,pw);await sleep(5000);
 await C.p.evaluate(()=>{const acc=accounts.find(a=>(a.trades||[]).some(t=>t.id==='skew-1'));if(acc.id!==activeAccountId)switchAccount(acc.id);const i=trades.findIndex(t=>t.id==='skew-1');trades[i]={...trades[i],pl:10,updatedAt:nowSynced()};syncActiveAccountTrades();});await sleep(6000);   // edit #1 (clock +1h)
 await D.p.evaluate(()=>{const acc=accounts.find(a=>(a.trades||[]).some(t=>t.id==='skew-1'));if(acc.id!==activeAccountId)switchAccount(acc.id);const i=trades.findIndex(t=>t.id==='skew-1');trades[i]={...trades[i],pl:20,updatedAt:nowSynced()};syncActiveAccountTrades();});await sleep(7000); // edit #2, truly later, correct clock
 const dbg=async(d)=>d.p.evaluate(()=>accounts.flatMap(a=>a.trades).filter(t=>t.id==='skew-1').map(t=>t.pl+'@'+t.updatedAt));console.log('   dbg C',await dbg(C),'D',await dbg(D),'now',Date.now());
 const c7=(await cloud(su2.localId)).find(x=>x.startsWith('skew-1:'));
 rec('S7 clock skew: the truly later edit (20) wins',c7==='skew-1:20','cloud '+c7+' (expected skew-1:20; skew-1:10 means the later edit was lost)');
 const lost7=await D.p.evaluate(async()=>(await window.__sbMirror.branches()).map(b=>b.source+':'+b.lost.length));const lostC=await C.p.evaluate(async()=>(await window.__sbMirror.branches()).map(b=>b.source+':'+b.lost.length));
 console.log('   recovery branches D',JSON.stringify(lost7),'C',JSON.stringify(lostC));
 console.log('   skew measured C',await C.p.evaluate(()=>Math.round(window.__clkSkew/1000)+'s'),'D',await D.p.evaluate(()=>Math.round(window.__clkSkew/1000)+'s'));console.log('SUMMARY',results.filter(r=>r.ok).length+'/'+results.length+' pass');
 await b.close();srv.close();})().catch(e=>{console.log('ERR',e.message);process.exit(1)});
