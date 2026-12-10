// With Playwright and Chromium installed: node tools/config_tasmota_probe_test.js [config.html] [screenshot.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'config.html'), screenshot] = process.argv.slice(2);
const assets = {
  '/config': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};
const meterA = '198.51.100.11';
const meterB = '198.51.100.22';
const result = { ok: true, pending: false, summary: 'OK · Sensor MeterA · Power 321 W', raw: '{"MeterA":{"Power":321}}' };

async function openSettings(t, { lang = 'en', holdResult = false, rejectStatus = 409 } = {}) {
  const requests = [];
  let release;
  const ready = holdResult ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
  const server = createServer(async (req, res) => {
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    switch (`${req.method} ${req.url}`) {
      case 'GET /api/config':
        return json({ tasmotaHost: meterA, tasmotaPort: 80, hitPollMs: 1000, hitRtuBaud: 9600 });
      case 'GET /api/status': return json({ setupComplete: true, uiLang: lang });
      case 'GET /api/knx/meta':
      case 'GET /api/tls': return json({});
      case 'POST /api/tasmota/probe': {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { tasmotaHost } = JSON.parse(Buffer.concat(chunks));
        const status = tasmotaHost === meterA ? 200 : rejectStatus;
        requests.push(`POST ${tasmotaHost} → ${status}`);
        if (status === 409) return json({ ok: false, pending: true, summary: 'Probe läuft bereits' }, status);
        return json({ ok: status === 200, pending: status === 200 }, status);
      }
      case 'GET /api/tasmota/probe/result':
        requests.push('GET result (MeterA)');
        await ready;
        return json(result);
      default: {
        const asset = req.method === 'GET' && assets[req.url];
        res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
        return res.end(asset ? asset[1] : undefined);
      }
    }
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
  await page.goto(`http://127.0.0.1:${server.address().port}/config#tasmota`);
  await page.waitForFunction(host => document.querySelector('[name="tasmotaHost"]').value === host, meterA);
  await page.evaluate(() => {
    const probe = window.probeTas;
    window.probeTas = (...args) => { window.probeDone = probe(...args); };
  });
  return {
    page, requests, release,
    button: page.locator('#tasmota button'),
    host: page.locator('[name="tasmotaHost"]'),
    enabled: page.locator('[name="tasmotaEnabled"]'),
    summary: page.locator('#probeSum'),
    raw: page.locator('#probeRaw'),
    done: () => page.evaluate(() => window.probeDone),
  };
}

test('accepted probe disables the button until it displays the submitted meter result', async t => {
  const { button, done, enabled, page, raw, release, requests, summary } = await openSettings(t, { holdResult: true });
  const poll = page.waitForRequest('**/api/tasmota/probe/result');
  await button.click();
  await poll;
  const disabled = await button.isDisabled();
  release();
  await done();
  assert.equal(await summary.textContent(), result.summary);
  assert.equal(await raw.textContent(), result.raw);
  assert.equal(await enabled.isChecked(), true);
  assert.equal(disabled, true);
  assert.equal(await button.isEnabled(), true);
  assert.deepEqual(requests, [`POST ${meterA} → 200`, 'GET result (MeterA)']);
});

for (const [lang, status, expected] of [
  ['en', 409, 'A Tasmota probe is already running.'],
  ['de', 409, 'Eine Tasmota-Abfrage läuft bereits.'],
  ['en', 503, 'Error'],
]) {
  test(`rejected probe (HTTP ${status}, ${lang}) never reads the previous result`, async t => {
    const { button, done, host, page, raw, requests, summary } = await openSettings(t, { lang, rejectStatus: status });
    await button.click();
    await done();
    assert.equal(await summary.textContent(), result.summary);
    await host.fill(meterB);
    const clearedOnEdit = await raw.textContent();
    await button.click();
    await done();
    const message = await summary.textContent();
    if (lang === 'en' && status === 409 && screenshot) await page.screenshot({ path: screenshot });
    t.diagnostic([...requests, `Result beside ${meterB}: ${message}`].join(' | '));
    assert.equal(message, expected);
    assert.equal(clearedOnEdit, '');
    assert.equal(await raw.textContent(), '');
    assert.equal(await button.isEnabled(), true);
    assert.deepEqual(requests, [`POST ${meterA} → 200`, 'GET result (MeterA)', `POST ${meterB} → ${status}`]);
  });
}

test('an address edit while an accepted probe is running discards its result', async t => {
  const { button, done, enabled, host, page, raw, release, requests, summary } = await openSettings(t, { holdResult: true });
  const poll = page.waitForRequest('**/api/tasmota/probe/result');
  await button.click();
  await poll;
  await host.fill(meterB);
  release();
  await done();
  assert.equal(await summary.textContent(), '');
  assert.equal(await raw.textContent(), '');
  assert.equal(await enabled.isChecked(), false);
  assert.equal(await button.isEnabled(), true);
  assert.deepEqual(requests, [`POST ${meterA} → 200`, 'GET result (MeterA)']);
});
