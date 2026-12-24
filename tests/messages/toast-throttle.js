'use strict';
/* Tests for: (1) the "main storage full" warning shows at most once per day, (2) the cloud-scan error text
 * blames browser storage (not the Firebase quota) when localStorage is full. Synthetic data only; every
 * request that is not to 127.0.0.1 is aborted. Run: node tests/messages/toast-throttle.js */
const fs = require('fs'), path = require('path'), http = require('http');
const REPO = path.resolve(__dirname, '..', '..'), PORT = +process.env.MSG_PORT || 8871, BASE = 'http://127.0.0.1:' + PORT;
let chromium; try { chromium = require('playwright').chromium; } catch (e) { chromium = require('/opt/npm-tools/node_modules/playwright').chromium; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = []; const ok = (n, c, ev) => { res.push({ n, c: !!c, ev }); console.log((c ? 'PASS ' : 'FAIL ') + n + (ev ? '  | ' + ev : '')); };

(async () => {
  const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html';
    const f = path.join(REPO, p); if (!f.startsWith(REPO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end(); }
    r.setHeader('content-type', { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' }[path.extname(f)] || 'application/octet-stream'); r.end(fs.readFileSync(f)); });
  await new Promise(r => srv.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ serviceWorkers: 'block', baseURL: BASE, viewport: { width: 1280, height: 900 } });
  await ctx.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await ctx.addInitScript(() => {   // localStorage "full" for the app's two data keys
    const SI = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (this === localStorage && /^mrmahmood_(accounts|notes)_v1$/.test(k)) throw new DOMException('injected quota', 'QuotaExceededError'); return SI.call(this, k, v); };
  });
  const open = async () => { const p = await ctx.newPage(); await p.goto('/index.html'); await sleep(1500);
    await p.evaluate(() => { window.__t = []; const o = window.showToast; window.showToast = function (m) { window.__t.push(String(m)); return o.apply(this, arguments); }; }); return p; };
  const edit = async (p, id) => { await p.evaluate((id) => { notes.push({ id, title: 'n', text: 'x', createdAt: 1, images: [], files: [] }); return syncNotes(); }, id); await sleep(1500); };
  const full = p => p.evaluate(() => window.__t.filter(m => /التخزين الرئيسي للمتصفح ممتلئ|Main browser storage is full/.test(m)).length);

  const full2 = p => p.evaluate(() => window.__t.filter(m => /تعذّر الحفظ في التخزين الرئيسي|Main storage failed/.test(m)).length);
  let p = await open();
  await edit(p, 'a1'); ok('1st edit with full storage shows the warning once', (await full(p)) === 1, 'count=' + await full(p));
  ok('1st edit also shows the save-failed warning once', (await full2(p)) === 1, 'count=' + await full2(p));
  await sleep(16000); await edit(p, 'a2');
  ok('2nd edit after >15 s does NOT repeat either warning (daily limit)', (await full(p)) === 1 && (await full2(p)) === 1, 'count=' + await full(p));
  await p.close();
  p = await open(); await edit(p, 'a3');
  ok('after closing and reopening (new session) neither shows again', (await full(p)) === 0 && (await full2(p)) === 0, 'count=' + await full(p));
  await p.evaluate(async () => { await idbSet('storageFullToastAt', Date.now() - 25 * 3600 * 1000); await idbSet('storageFailToastAt', Date.now() - 25 * 3600 * 1000); }); await sleep(300);
  await sleep(16000); await edit(p, 'a4');
  ok('25 hours later both show again', (await full(p)) === 1 && (await full2(p)) === 1, 'count=' + await full(p));
  const kept = await p.evaluate(() => (typeof notes !== 'undefined' ? notes.map(n => n.id) : []));
  ok('data untouched: all 4 test notes still in memory', ['a1', 'a2', 'a3', 'a4'].every(i => kept.includes(i)), kept.join(','));
  await p.close(); await browser.close(); srv.close();

  /* (2) the cloud-scan error classification, using the real error text seen on the phone */
  const src = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const m = src.match(/const _storageFull = (.+?);\n/); ok('classifier present in code', !!m);
  const cls = new Function('code', 'e', 'const _em=String(e&&e.message||"");return ' + m[1].replace(/\b_em\b/g, '_em'));
  const phone = { name: 'Error', message: "FIRESTORE (12.18.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815) CONTEXT: {\"Pe\":\"QuotaExceededError: Failed to execute 'setItem' on 'Storage'\"}" };
  ok('phone error text => classified as storage full', cls('unknown', phone) === true);
  ok('real Firestore quota (resource-exhausted) => NOT storage full', cls('resource-exhausted', { message: 'Quota exceeded.' }) === false);
  ok('offline/permission errors => NOT storage full', cls('permission-denied', { message: 'Missing or insufficient permissions.' }) === false && cls('unavailable', { message: 'offline' }) === false);
  const bad = res.filter(x => !x.c).length; console.log(bad ? 'FAILED ' + bad : 'ALL PASS ' + res.length); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('ERROR', e); process.exit(2); });
