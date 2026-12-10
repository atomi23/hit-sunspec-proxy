// With Playwright and Chromium installed: node tools/system_poll_test.js [system.html] [screenshot.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'system.html'), screenshot] = process.argv.slice(2);
const assets = {
  '/system': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};
const system = {
  board: 'WT32-ETH01', chip: 'ESP32', chipRev: 3, cores: 2, cpuMhz: 240,
  heapBytes: 327680, heapFree: 196608, heapMin: 184320, heapBlock: 131072,
  flashBytes: 4194304, fsBytes: 196608, fsUsed: 16384, tasks: 18,
  version: '0.7.3', build: 'Dec 10 2026', sketchBytes: 1800000, sketchFree: 1966080,
  arduino: '3.3.1', sdk: '5.5.1', uptimeS: 7540, resetReason: 'Power on',
  ipEth: '192.0.2.42', ipWifi: '-', mac: '02:00:00:00:00:42',
  features: { sunspec: true, gateway: true },
};

async function observe(t, browser, responseFor, windowMs, saveScreenshot) {
  const requests = [];
  let pending = 0;
  const server = createServer((req, res) => {
    if (req.url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ uiLang: 'en', version: system.version, ipShown: system.ipEth }));
    }
    if (req.url === '/api/system') {
      const request = { start: performance.now(), concurrent: ++pending, aborted: false };
      requests.push(request);
      const { cpu, bodyDelay = 0 } = responseFor(requests.length);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.flushHeaders();
      const sendBody = () => res.end(JSON.stringify({ ...system, cpu: [cpu, 24] }));
      const timer = bodyDelay === Infinity ? null : setTimeout(sendBody, bodyDelay);
      res.on('close', () => {
        clearTimeout(timer);
        request.aborted = !res.writableFinished;
        pending--;
      });
      return;
    }
    const asset = assets[req.url];
    res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
    res.end(asset ? asset[1] : undefined);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.addInitScript(() => {
    window.cpuReadings = [];
    document.addEventListener('DOMContentLoaded', () => {
      const load = document.getElementById('sLoad');
      new MutationObserver(() => {
        const cpu = load.querySelector('dd').textContent;
        if (window.cpuReadings.at(-1) !== cpu) window.cpuReadings.push(cpu);
      }).observe(load, { childList: true });
    });
  });

  const first = page.waitForResponse(r => new URL(r.url()).pathname === '/api/system');
  await page.goto(`http://127.0.0.1:${server.address().port}/system`);
  await first;
  const end = requests[0].start + windowMs;
  await delay(Math.max(0, end - performance.now()));
  const samples = requests.filter(r => r.start < end);
  const maxConcurrent = Math.max(...samples.map(r => r.concurrent));
  const aborted = samples.flatMap((r, i) => r.aborted ? [i + 1] : []);
  const cpu = await page.evaluate(() => window.cpuReadings);
  t.diagnostic(`${windowMs} ms: requests=${samples.length}, max concurrent=${maxConcurrent}, aborted=[${aborted}], CPU=${cpu.join(' → ')}`);
  if (saveScreenshot && screenshot) await page.screenshot({ path: screenshot, fullPage: true });
  return { count: samples.length, maxConcurrent, aborted, cpu };
}

test('Overview polls /api/system one at a time and recovers from a stalled body', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());

  await t.test('a first body delayed by 5 seconds cannot overwrite newer telemetry', async t => {
    const result = await observe(t, browser, n => n === 1 ? { cpu: 10, bodyDelay: 5000 } : { cpu: 88 }, 7000);
    assert.deepEqual(result, { count: 2, maxConcurrent: 1, aborted: [], cpu: ['10 %', '88 %'] });
  });

  await t.test('fast responses keep the two-second refresh cadence', async t => {
    const result = await observe(t, browser, n => ({ cpu: 30 + n }), 7000, true);
    assert.deepEqual(result, { count: 4, maxConcurrent: 1, aborted: [], cpu: ['31 %', '32 %', '33 %', '34 %'] });
  });

  await t.test('a body that never completes times out and the next poll renders', async t => {
    const result = await observe(t, browser, n => n === 2 ? { cpu: 10, bodyDelay: Infinity } : { cpu: n === 1 ? 88 : 42 }, 11500);
    assert.deepEqual(result, { count: 3, maxConcurrent: 1, aborted: [2], cpu: ['88 %', '42 %'] });
  });
});
