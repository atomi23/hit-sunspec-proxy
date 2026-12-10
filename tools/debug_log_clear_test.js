// With Playwright and Chromium installed: node tools/debug_log_clear_test.js [debug.html] [screenshot.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'debug.html'), screenshot] = process.argv.slice(2);
const assets = {
  '/debug': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};

for (const { name, hash, api, panel, rows, empty, payload } of [
  { name: 'System', hash: '', api: '/api/events', panel: '#pSys', rows: '#sys', empty: 'No entries yet.',
    payload: msg => ({ uptimeMs: 60000, hitPolls: 1, hitFails: 0, events: msg ? [{ t: 1000, lv: 'W', src: 'HIT', msg }] : [] }) },
  { name: '§14a writes', hash: '#writes', api: '/api/debug', panel: '#pW', rows: '#tb', empty: '',
    payload: note => ({ uptimeMs: 60000, wMaxLimPct: 10000, count: Number(Boolean(note)),
      events: note ? [{ t: 1000, fc: 6, addr: 123, val: 42, note }] : [] }) },
]) {
  test(`${name} log ignores a pre-clear response that finishes after clear`, { timeout: 30000 }, async t => {
    const oldEntry = name === 'System' ? 'Old HIT timeout' : 'Old write';
    let entry = oldEntry;
    let holdNext = false;
    let held;
    const server = createServer((req, res) => {
      const json = data => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (req.method === 'GET' && req.url === '/api/status') return json({ uiLang: 'en' });
      if (req.method === 'POST' && req.url === `${api}/clear`) {
        entry = '';
        return json({ ok: true });
      }
      if (req.method === 'GET' && req.url === api) {
        const snapshot = payload(entry);
        if (!holdNext) return json(snapshot);
        holdNext = false;
        held = () => res.end(JSON.stringify(snapshot));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.flushHeaders();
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => { window.setInterval = () => {}; });
    await page.goto(`http://127.0.0.1:${server.address().port}/debug${hash}`);
    await page.locator(rows).getByText(oldEntry, { exact: true }).waitFor();

    // Observe the actual Refresh click's promise so the final assertion runs after rendering.
    await page.evaluate(() => {
      const refresh = window.refresh;
      window.refresh = () => {
        const done = refresh();
        window.lastRefresh = done;
        return done;
      };
    });
    const buttons = page.locator(panel);
    const refresh = buttons.getByRole('button', { name: 'Refresh', exact: true });
    const clear = buttons.getByRole('button', { name: 'Clear log', exact: true });
    const response = path => page.waitForResponse(r => new URL(r.url()).pathname === path && r.status() === 200);
    const waitForEmpty = () => page.waitForFunction(({ rows, empty }) => document.querySelector(rows).textContent === empty, { rows, empty });
    const delayRefresh = async () => {
      holdNext = true;
      await Promise.all([response(api), refresh.click()]);
      return { release: held, done: await page.evaluateHandle(() => ({ promise: window.lastRefresh })) };
    };

    const stale = await delayRefresh();
    await Promise.all([response(`${api}/clear`), clear.click()]);
    await waitForEmpty();

    stale.release();
    await stale.done.evaluate(({ promise }) => promise);
    const after = await page.locator(rows).textContent();
    if (screenshot && name === 'System') await page.screenshot({ path: screenshot, fullPage: true });
    t.diagnostic(`After clear: ${JSON.stringify(empty)}; after held response: ${JSON.stringify(after)}`);
    assert.equal(after, empty);

    entry = 'New entry after clear';
    await refresh.click();
    await page.locator(rows).getByText(entry, { exact: true }).waitFor();

    // A successful clear invalidates old requests even before the new body is available.
    const before = await page.locator(rows).textContent();
    entry = 'Another pre-clear entry';
    const pending = await delayRefresh();
    holdNext = true;
    await Promise.all([response(`${api}/clear`), response(api), clear.click()]);
    pending.release();
    await pending.done.evaluate(({ promise }) => promise);
    assert.equal(await page.locator(rows).textContent(), before);
    held();
    await waitForEmpty();
  });
}
