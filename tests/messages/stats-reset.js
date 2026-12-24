'use strict';
/* Counters panel: reset button, persistence when localStorage is full (IndexedDB), cache/server split exists.
 * Synthetic only; all non-127.0.0.1 requests aborted. Run: node tests/messages/stats-reset.js */
const fs = require('fs'), path = require('path'), http = require('http');
const REPO = path.resolve(__dirname, '..', '..'), PORT = +process.env.MSG_PORT || 8873, BASE = 'http://127.0.0.1:' + PORT;
let chromium; try { chromium = require('playwright').chromium; } catch (e) { chromium = require('/opt/npm-tools/node_modules/playwright').chromium; }
const sleep = ms => new Promise(r => setTimeout(r, ms)); const res = [];
const ok = (n, c, ev) => { res.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (ev ? '  | ' + ev : '')); };
(async () => {
  const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html'; const f = path.join(REPO, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end(); }
    r.setHeader('content-type', { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' }[path.extname(f)] || 'application/octet-stream'); r.end(fs.readFileSync(f)); });
  await new Promise(r => srv.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ serviceWorkers: 'block', baseURL: BASE, viewport: { width: 1280, height: 900 } });
  await ctx.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await ctx.addInitScript(() => { const SI = Storage.prototype.setItem;   // localStorage "full" for the counters key and the data keys
    Storage.prototype.setItem = function (k, v) { if (this === localStorage && /^mrmahmood_(cloudstats|accounts|notes)_v1$/.test(k)) throw new DOMException('q', 'QuotaExceededError'); return SI.call(this, k, v); }; });
  const open = async () => { const p = await ctx.newPage(); await p.goto('/index.html'); await sleep(1500); return p; };
  const panel = async p => { await p.evaluate(() => { const e = document.querySelector('[data-view="settings"]'); e && e.click(); }); await sleep(2600); };
  let p = await open(); await panel(p);
  ok('reset button exists in the diagnostics panel', await p.$('#sbStatsResetBtn') !== null);
  ok('counter line shows the "from local cache" split', /منها من الذاكرة المحلية/.test(await p.evaluate(() => (document.getElementById('sbStatsText') || {}).textContent || '')));
  await p.evaluate(() => { window.pushToCloud(); window.pushToCloud(); }); await sleep(2500);   // bumps S.pushes and saves
  const n1 = await p.evaluate(() => window.__sbStats.pushes); ok('counter moved (pushes>0)', n1 > 0, 'pushes=' + n1);
  await p.close(); p = await open(); await sleep(800);
  const n2 = await p.evaluate(() => window.__sbStats.pushes);
  ok('with localStorage full, the counter survives an app restart (IndexedDB)', n2 >= n1 && n2 > 0, 'before=' + n1 + ' after=' + n2);
  const data = await p.evaluate(() => JSON.stringify(accounts).length);
  await panel(p); await p.click('#sbStatsResetBtn'); await sleep(400);
  const z = await p.evaluate(() => Object.entries(window.__sbStats).filter(([k, v]) => typeof v === 'number').every(([k, v]) => v === 0));
  ok('reset button zeroes all counters', z);
  const data2 = await p.evaluate(() => JSON.stringify(accounts).length); ok('reset did not touch user data', data === data2, data + ' vs ' + data2);
  await p.close(); p = await open(); await sleep(800);
  ok('after another restart the counters stay zero (not resurrected)', await p.evaluate(() => window.__sbStats.pushes) === 0);
  await browser.close(); srv.close(); const bad = res.filter(x => !x).length; console.log(bad ? 'FAILED ' + bad : 'ALL PASS ' + res.length); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('ERROR', e); process.exit(2); });
