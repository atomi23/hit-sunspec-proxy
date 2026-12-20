// With Playwright and Chromium installed: node tools/ota_upload_test.js [ota.html] [pending.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'ota.html'), screenshot] = process.argv.slice(2);
const assets = {
  '/ota': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};

async function openOta(t, upload, restart) {
  const server = createServer(async (req, res) => {
    const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.method === 'GET' && req.url === '/api/status') {
      return json(200, { uiLang: 'de', uiTheme: 'mint', version: '0.7.2', uptimeS: 4200, resetReason: 'Power-on' });
    }
    if (req.method === 'POST' && req.url === '/api/ota') {
      for await (const chunk of req) { /* Drain the multipart body before replying. */ }
      return upload(json);
    }
    if (req.method === 'POST' && req.url === '/api/restart' && restart) return restart(json);
    const asset = req.method === 'GET' && assets[req.url];
    return res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {}).end(asset?.[1]);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1080, height: 960 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}/ota`);
  await page.waitForFunction(() => document.querySelector('#ver').textContent === '0.7.2');
  const file = page.locator('#f');
  await file.setInputFiles({ name: 'firmware.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(65536) });
  const button = page.getByRole('button', { name: 'Hochladen', exact: true });
  return { page, file, button, message: page.locator('#msg'), fill: page.locator('#fill') };
}

test('a second Upload click cannot interrupt a pending OTA upload', { timeout: 15000 }, async t => {
  let release, firstReceived;
  const firstRequest = new Promise(resolve => { firstReceived = resolve; });
  let posts = 0;
  const { page, file, button, message, fill } = await openOta(t, json => {
    if (++posts > 1) {
      return json(409, { ok: false, error: 'Ein anderes Update läuft oder du bist nicht angemeldet.' });
    }
    release = () => json(200, { ok: true, reboot: true });
    firstReceived();
  });
  // Observe handler completion without altering its behavior, even when the click is blocked.
  await page.evaluate(() => {
    const go = window.go;
    window.otaAttempts = [];
    window.go = () => {
      const attempt = go();
      window.otaAttempts.push(attempt);
      return attempt;
    };
  });
  await button.click();
  await firstRequest;
  await page.waitForFunction(() => document.querySelector('#fill').style.width === '100%');
  const { x, y, width, height } = await button.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
  await page.evaluate(() => window.otaAttempts[1]);

  const pending = {
    posts,
    message: await message.textContent(),
    progress: await fill.evaluate(el => el.style.width),
    buttonDisabled: await button.isDisabled(),
    fileDisabled: await file.isDisabled(),
  };
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
  release();
  await page.evaluate(() => window.otaAttempts[0]);
  const complete = await message.textContent();
  t.diagnostic(`Pending after two clicks: ${JSON.stringify(pending)} | Original POST → 200: ${complete}`);
  assert.deepEqual(pending, {
    posts: 1,
    message: 'Upload läuft… Gerät nicht trennen.',
    progress: '100%',
    buttonDisabled: true,
    fileDisabled: true,
  });
  assert.match(complete, /^Flash OK/);
  assert.equal(await fill.evaluate(el => el.style.width), '100%');
  assert.equal(await button.isDisabled(), true);
  await page.evaluate(() => window.go());
  assert.equal(posts, 1);
  assert.equal(await message.textContent(), complete);
});

test('an OTA failure unlocks the controls for a retry', async t => {
  let posts = 0;
  const { page, file, button, message } = await openOta(t, json => {
    if (++posts === 1) return json(500, { ok: false, error: 'Testfehler' });
    return json(200, { ok: true, reboot: true });
  });
  await button.click();
  await page.getByText('Fehler: Testfehler', { exact: true }).waitFor();
  assert.equal(await button.isDisabled(), false);
  assert.equal(await file.isDisabled(), false);
  await button.click();
  await page.getByText(/^Flash OK/).waitFor();
  assert.match(await message.textContent(), /^Flash OK/);
  assert.equal(posts, 2);
});

test('Restart is disabled during a pending upload and available again on failure', { timeout: 15000 }, async t => {
  let received, release;
  const pending = new Promise(resolve => { received = resolve; });
  const { page, button } = await openOta(t, json => {
    release = () => json(500, { ok: false, error: 'Testfehler' });
    received();
  }, json => json(200, { ok: true }));
  const restart = page.getByRole('button', { name: 'Jetzt neu starten', exact: true });
  assert.equal(await restart.isEnabled(), true);
  await button.click();
  await pending;
  const disabled = await restart.isDisabled();
  release();
  await page.getByText('Fehler: Testfehler', { exact: true }).waitFor();
  const enabledAfterFailure = await restart.isEnabled();
  await restart.click();
  await page.getByText('Startet neu, Seite lädt in 10 s neu.', { exact: true }).waitFor();
  t.diagnostic(`Local upload: Restart disabled while pending = ${disabled}; enabled after failure = ${enabledAfterFailure}`);
  assert.equal(disabled, true, 'Restart must be disabled during the upload');
  assert.equal(enabledAfterFailure, true);
});

test('Restart from a second tab reports the OTA conflict without reloading', { timeout: 15000 }, async t => {
  let received, active = false;
  const pending = new Promise(resolve => { received = resolve; });
  const busy = 'Während eines Firmware-Updates ist kein Neustart möglich.';
  const { page, button } = await openOta(t, () => {
    active = true;
    received();
  }, json => active ? json(409, { ok: false, error: busy }) : json(200, { ok: true }));
  const other = await page.context().newPage();
  await other.clock.install();
  await other.goto(page.url());
  await button.click();
  await pending;
  const response = other.waitForResponse(r => r.url().endsWith('/api/restart'));
  await other.getByRole('button', { name: 'Jetzt neu starten', exact: true }).click();
  assert.equal((await response).status(), 409);
  const message = other.locator('#smsg');
  await message.filter({ hasText: /./ }).waitFor();
  const shown = await message.textContent();
  let navigated = false;
  other.on('framenavigated', frame => { if (frame === other.mainFrame()) navigated = true; });
  await other.clock.runFor(11000);
  t.diagnostic(`Second tab: HTTP 409; message: ${shown}; reloaded: ${navigated}`);
  assert.equal(shown, busy);
  assert.equal(navigated, false);
  assert.doesNotMatch(shown, /Startet neu/);
});

test('Canceling the upload unlocks Restart', { timeout: 15000 }, async t => {
  let received;
  const pending = new Promise(resolve => { received = resolve; });
  const { page, button } = await openOta(t, received);
  await page.evaluate(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...args) {
      window.uploadRequest = this;
      return send.apply(this, args);
    };
  });
  await button.click();
  await pending;
  await page.evaluate(() => window.uploadRequest.abort());
  await page.getByText('Fehler: Upload abgebrochen', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Jetzt neu starten', exact: true }).isEnabled(), true);
});
