// With Playwright and Chromium installed: node tools/dashboard_stale_status_test.js [dashboard.html] [screenshot.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'dashboard.html'), screenshot] = process.argv.slice(2);
const assets = {
  '/': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};

function statusPayload(pvW, extra = {}) {
  return {
    setupComplete: true,
    uiLang: 'en',
    uiTheme: 'mint',
    version: '0.7.2',
    ipShown: '192.168.1.50',
    hitOk: true,
    ethOk: true,
    sunspecClient: false,
    dataOrigin: 'NATIVE',
    pvW,
    pv1W: pvW,
    pv2W: 0,
    pv3W: 0,
    pv4W: 0,
    batW: 0,
    soc: 55,
    soh: 98,
    batV: 52.4,
    batA: 0,
    gridW: 100,
    gridW1: 100,
    gridW2: 0,
    gridW3: 0,
    v1: 230.1,
    v2: 230.4,
    v3: 229.8,
    i1: 0.4,
    i2: 0,
    i3: 0,
    freqHz: 50.0,
    energyPvKwh: 2104.0,
    energyImpKwh: 12.3,
    energyExpKwh: 89.4,
    lastHitAgeMs: 0,
    features: {
      sunspec: true,
      mqtt: false,
      gateway: false,
      knx: false,
      tasmota: false,
      cloud: false,
      akku: false,
    },
    hasDisplay: true,
    ...extra,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test('Live distinguishes a missing HIT response from a fresh or previous one', async t => {
  let status = statusPayload(0, { hitOk: false, lastHitAgeMs: null, dataOrigin: 'NONE' });
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(status));
    }
    const asset = req.method === 'GET' && assets[req.url];
    res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
    res.end(asset ? asset[1] : undefined);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');

  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => document.getElementById('dHit').textContent === 'no response');
  const age = page.locator('#age');
  assert.equal(await age.textContent(), 'No HIT response yet');

  status.uiLang = 'de';
  await page.evaluate(() => refresh());
  assert.equal(await age.textContent(), 'Noch keine Antwort vom HIT');

  status = statusPayload(900);
  await page.evaluate(() => refresh());
  assert.equal(await age.textContent(), 'Last HIT response 0 s ago');

  status.hitOk = false;
  status.lastHitAgeMs = 31000;
  await page.evaluate(() => refresh());
  assert.equal(await page.locator('#dHit').textContent(), 'no response');
  assert.equal(await age.textContent(), 'Last HIT response 31 s ago');
});

test('late older /api/status response does not overwrite newer Live telemetry', async t => {
  let statusCount = 0;
  const req2Started = deferred();
  const releaseReq2 = deferred();
  let req2Done = null;
  let nextPvW = 4200;

  const server = createServer((req, res) => {
    const json = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && req.url === '/api/poll') {
      return json({ ok: true });
    }
    if (req.method === 'GET' && req.url === '/api/status') {
      statusCount++;
      const n = statusCount;
      if (n === 1) return json(statusPayload(900));
      if (n === 2) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        req2Started.resolve();
        req2Done = releaseReq2.promise.then(() => {
          res.end(JSON.stringify(statusPayload(1100)));
        });
        return;
      }
      return json(statusPayload(nextPvW));
    }
    const asset = req.method === 'GET' && assets[req.url];
    res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
    res.end(asset ? asset[1] : undefined);
  });

  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    releaseReq2.resolve();
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');

  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1120 } });
  page.setDefaultTimeout(5000);

  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => document.getElementById('vPv').textContent === '900W');

  // Wrap refresh() to observe when the delayed request #2 promise settles.
  await page.evaluate(() => {
    const orig = window.refresh;
    window.__refreshes = [];
    window.refresh = function wrappedRefresh() {
      const p = orig.apply(this, arguments);
      window.__refreshes.push(p);
      return p;
    };
  });

  // Trigger request #2 (delayed body: 1,100 W) and wait until headers are open.
  const pollBtn = page.getByRole('button', { name: 'Poll HIT now', exact: true });
  await pollBtn.click();
  await req2Started.promise;

  // Trigger request #3 (fast: 4,200 W) while request #2 is still pending.
  await pollBtn.click();
  await page.waitForFunction(() => document.getElementById('vPv').textContent === '4,200W');

  // Now complete the older request #2 (1,100 W) and wait for its refresh() to finish.
  releaseReq2.resolve();
  await req2Done;
  await page.evaluate(() => window.__refreshes[0]);

  const pvAfterStale = await page.locator('#vPv').textContent();
  const houseAfterStale = await page.locator('#vHouse').textContent();
  const totalAfterStale = await page.locator('#tStr tr').last().locator('td').last().textContent();
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
  t.diagnostic(`After stale #2 settled: vPv=${pvAfterStale}, vHouse=${houseAfterStale}, total=${totalAfterStale}`);

  assert.equal(pvAfterStale, '4,200W');
  assert.equal(houseAfterStale, '4,300W');
  assert.equal(totalAfterStale, '4,200 W');

  // A subsequent newer refresh (#4) must still update the display.
  nextPvW = 4500;
  await pollBtn.click();
  await page.waitForFunction(() => document.getElementById('vPv').textContent === '4,500W');
});

test('failed newer /api/status does not discard a valid in-flight response', async t => {
  let statusCount = 0;
  const req2Started = deferred();
  const releaseReq2 = deferred();
  let req2Done = null;

  const server = createServer((req, res) => {
    const json = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && req.url === '/api/poll') return json({ ok: true });
    if (req.method === 'GET' && req.url === '/api/status') {
      statusCount++;
      if (statusCount === 1) return json(statusPayload(900));
      if (statusCount === 2) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        req2Started.resolve();
        req2Done = releaseReq2.promise.then(() => {
          res.end(JSON.stringify(statusPayload(2400)));
        });
        return;
      }
      return json({ ok: false, error: 'temporary' }, 500);
    }
    const asset = req.method === 'GET' && assets[req.url];
    res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
    res.end(asset ? asset[1] : undefined);
  });

  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    releaseReq2.resolve();
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');

  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1120 } });
  page.setDefaultTimeout(5000);

  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => document.getElementById('vPv').textContent === '900W');

  await page.evaluate(() => {
    const orig = window.refresh;
    window.__refreshes = [];
    window.refresh = function wrappedRefresh() {
      const p = orig.apply(this, arguments);
      window.__refreshes.push(p);
      return p;
    };
  });

  const pollBtn = page.getByRole('button', { name: 'Poll HIT now', exact: true });
  await pollBtn.click();
  await req2Started.promise;

  // Request #3 fails with HTTP 500 while #2 is still pending.
  await pollBtn.click();
  await page.waitForFunction(() => window.__refreshes.length >= 2);
  await page.evaluate(() => window.__refreshes[1]);

  // Request #2 succeeds with 2,400 W and should still render.
  releaseReq2.resolve();
  await req2Done;
  await page.evaluate(() => window.__refreshes[0]);

  assert.equal(await page.locator('#vPv').textContent(), '2,400W');
});
