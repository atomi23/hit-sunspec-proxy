// With Playwright and Chromium installed: node tools/config_hit_write_test.js [config.html] [failure.png] [loading.png] [save-edit.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'config.html'), screenshot, loadingScreenshot, saveEditScreenshot] = process.argv.slice(2);
const assets = {
  '/config': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};

for (const saveStatus of [500, 200]) {
  test(`HIT write after HTTP ${saveStatus} config save`, async t => {
    const config = {
      hitPollMs: 1000, hitRtuBaud: 9600, hitWriteEnabled: true,
      batMaxChargePct: 100, batMaxDischargePct: 100, batMaxSoc: 100, batMinSoc: 10,
      apcEnabled: true, apcPwrLmtPct10: 750,
    };
    const requests = [];
    const server = createServer(async (req, res) => {
      const json = (data, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      switch (`${req.method} ${req.url}`) {
        case 'GET /api/config': return json(config);
        case 'GET /api/status': return json({ setupComplete: true, uiLang: 'de', hitOk: true });
        case 'GET /api/knx/meta':
        case 'GET /api/tls': return json({});
        case 'POST /api/config': {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks));
          requests.push(`POST /api/config → ${saveStatus} (APC ${body.apcPwrLmtPct10})`);
          if (saveStatus === 500) return json({ ok: false, error: 'Nicht genug Arbeitsspeicher.' }, 500);
          Object.assign(config, body);
          return json({ ok: true });
        }
        case 'POST /api/control/apply':
          requests.push(`POST /api/control/apply (persisted APC ${config.apcPwrLmtPct10})`);
          return json({ ok: true, pending: true, done: false });
        case 'GET /api/control/result':
          requests.push('GET /api/control/result');
          return json({ ok: true, pending: false, done: true });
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
    const dialogs = [];
    page.on('dialog', async dialog => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/config#ctrl`);
    await page.waitForFunction(() => document.querySelector('[name="apcPwrLmtPct10"]').value === '750');
    await page.locator('[name="apcPwrLmtPct10"]').fill('500');
    // Wait for the real click handler to finish before asserting that no request was sent.
    await page.evaluate(() => {
      const apply = window.applyCtrl;
      window.applyCtrl = () => { window.hitWriteDone = apply(); };
    });
    await page.getByRole('button', { name: 'Jetzt an HIT schreiben', exact: true }).click();
    await page.evaluate(() => window.hitWriteDone);
    const message = await page.locator('#saved').textContent();
    if (saveStatus === 500 && screenshot) await page.screenshot({ path: screenshot, fullPage: true });
    t.diagnostic([...requests, `Save message: ${message}`, `HIT dialog: ${dialogs.join(', ') || 'none'}`].join(' | '));
    assert.equal(message, saveStatus === 500 ? 'Speichern fehlgeschlagen' : 'Gespeichert');
    assert.deepEqual(requests, [
      `POST /api/config → ${saveStatus} (APC 500)`,
      ...(saveStatus === 500 ? [] : ['POST /api/control/apply (persisted APC 500)', 'GET /api/control/result']),
    ]);
    assert.deepEqual(dialogs, saveStatus === 500 ? [] : ['An HIT geschrieben']);
  });
}

for (const [endpoint, lang] of [['config', 'de'], ['knx/meta', 'en']]) {
  test(`Settings Save waits for /api/${endpoint} and can retry an HTTP failure`, async t => {
    const untouched = {
      hitHost: '192.0.2.50', wifiEnabled: true, staSsid: 'Test Wi-Fi',
      mqttEnabled: true, mqttHost: 'broker.example.test',
      knxCh: [{ ena: true, ga: '1/2/3', dpt: 14056 }],
    };
    const config = { ...untouched, hitPollMs: 1000, hitRtuBaud: 9600, apcPwrLmtPct10: 750 };
    const responses = {
      '/api/config': config,
      '/api/knx/meta': { points: [{ id: 'pv_w', label: 'PV', kind: 'PowerW', dpt: 14056 }] },
      '/api/status': { setupComplete: true, uiLang: lang },
      '/api/tls': {},
    };
    const posts = [];
    const server = createServer((req, res) => {
      const asset = req.method === 'GET' && assets[req.url];
      res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
      res.end(asset ? asset[1] : undefined);
    });
    server.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }));
    await once(server, 'listening');
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(5000);
    let release, started;
    const held = new Promise(resolve => { release = resolve; });
    const requested = new Promise(resolve => { started = resolve; });
    let first = true;
    await page.route('**/api/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (route.request().method() === 'POST') {
        posts.push({ pathname, body: route.request().postDataJSON() });
        return route.fulfill({ json: { ok: true, done: true } });
      }
      if (pathname === '/api/' + endpoint && first) {
        first = false;
        started();
        await held;
        return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      }
      return route.fulfill({ json: responses[pathname] || {} });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/config#ctrl`);
    await requested;
    const en = lang === 'en';
    const save = page.getByRole('button', { name: en ? 'Save' : 'Speichern', exact: true });
    await page.evaluate(() => {
      const save = window.save;
      window.save = () => { window.settingsSaveDone = save(); return window.settingsSaveDone; };
    });
    async function clickEvenIfDisabled(button) {
      const box = await button.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.evaluate(() => window.settingsSaveDone);
    }
    await clickEvenIfDisabled(save);
    if (endpoint === 'config' && loadingScreenshot) await page.screenshot({ path: loadingScreenshot });
    const previousSave = await page.locator('#saved').textContent();
    t.diagnostic(JSON.stringify({
      saved: previousSave,
      posts: posts.map(({ body }) => Object.fromEntries(Object.keys(untouched).map(k => [k, body[k]]))),
    }));
    assert.deepEqual(posts.map(p => p.pathname), [], 'Save during loading must not POST');
    assert.equal(await save.isDisabled(), true);
    assert.equal(await page.getByText(en ? 'Loading settings…' : 'Einstellungen werden geladen…', { exact: true }).isVisible(), true);
    assert.equal(await page.evaluate(() => window.save()), false, 'direct save is guarded');

    release();
    const retry = page.getByRole('button', { name: en ? 'Retry' : 'Erneut versuchen' });
    await retry.waitFor();
    assert.equal(await page.getByText(en ? 'Could not load settings.' : 'Einstellungen konnten nicht geladen werden.', { exact: true }).isVisible(), true);
    await clickEvenIfDisabled(save);
    assert.equal(await page.evaluate(() => window.save()), false, 'direct save is still guarded');
    await page.evaluate(() => window.applyCtrl());
    assert.deepEqual(posts, [], 'failed loading must not POST');

    await retry.click();
    await page.locator('[name="apcPwrLmtPct10"]').fill('500');
    await save.click();
    await page.evaluate(() => window.settingsSaveDone);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].pathname, '/api/config');
    assert.equal(posts[0].body.apcPwrLmtPct10, 500);
    for (const [key, value] of Object.entries(untouched)) assert.deepEqual(posts[0].body[key], value, key);
  });
}

for (const editDuring of ['POST', 'refresh']) {
  test(`Settings preserves newer edits during Save ${editDuring}`, async t => {
    const config = {
      deviceName: 'Original proxy', hitWriteEnabled: true, sunspecWriteToHit: true,
      apcEnabled: false, apcPwrLmtPct10: 1000,
    };
    const posts = [];
    const server = createServer((req, res) => {
      const asset = req.method === 'GET' && assets[req.url];
      res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
      res.end(asset ? asset[1] : undefined);
    });
    server.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }));
    await once(server, 'listening');
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    page.setDefaultTimeout(5000);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let doneHolding = false;
    await page.route('**/api/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/config' && route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        posts.push({ name: body.deviceName, enabled: body.apcEnabled, limit: body.apcPwrLmtPct10 });
        if (editDuring === 'POST' && posts.length === 1) await held;
        Object.assign(config, body);
        return route.fulfill({ json: { ok: true } });
      }
      if (pathname === '/api/config') {
        if (editDuring === 'refresh' && posts.length === 1 && !doneHolding) {
          await held;
          // A forwarded 40% SunSpec limit changes the server's APC settings after the POST.
          Object.assign(config, { apcEnabled: true, apcPwrLmtPct10: 400 });
        }
        return route.fulfill({ json: config });
      }
      if (pathname === '/api/status') return route.fulfill({ json: { setupComplete: true, uiLang: 'en' } });
      return route.fulfill({ json: {} });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/config#netz`);
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const discard = page.getByRole('button', { name: 'Discard changes', exact: true });
    const name = page.locator('[name="deviceName"]');
    await page.locator('#configLoading').waitFor({ state: 'hidden' });
    assert.equal(await name.inputValue(), 'Original proxy');
    await name.fill('Kitchen proxy');
    const pending = page.waitForRequest(req =>
      new URL(req.url()).pathname === '/api/config' && req.method() === (editDuring === 'POST' ? 'POST' : 'GET'));
    await save.click();
    await pending;
    await name.fill('Garage proxy');
    const actionsDisabled = await save.isDisabled() && await discard.isDisabled();
    const refreshed = page.waitForResponse(res =>
      new URL(res.url()).pathname === '/api/config' && res.request().method() === 'GET');
    doneHolding = true;
    release();
    await refreshed;
    await page.locator('#configLoading').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('[onclick="save()"]').disabled);
    if (editDuring === 'POST' && saveEditScreenshot) await page.screenshot({ path: saveEditScreenshot, fullPage: true });
    t.diagnostic(`POSTed: ${posts.map(p => p.name).join(', ')} | Form: ${await name.inputValue()} | Status: ${await page.locator('#saved').textContent()}`);
    assert.equal(await name.inputValue(), 'Garage proxy', 'a completed save must not overwrite a newer edit');
    assert.equal(actionsDisabled, true, 'Save and Discard must not overlap an in-flight save');
    assert.equal(await page.locator('#saved').textContent(), 'Newer changes are not saved');
    const first = { name: 'Kitchen proxy', enabled: false, limit: 1000 };
    assert.deepEqual(posts, [first]);

    await save.click();
    await page.waitForFunction(() => document.getElementById('saved').textContent === 'Saved');
    const second = {
      name: 'Garage proxy', enabled: editDuring === 'refresh',
      limit: editDuring === 'refresh' ? 400 : 1000,
    };
    assert.deepEqual(posts, [first, second], 'the next POST must use the refreshed SunSpec APC limit');
    await name.fill('Unsaved draft');
    await discard.click();
    await page.waitForFunction(() => document.querySelector('[name="deviceName"]').value === 'Garage proxy');
    assert.deepEqual(posts, [first, second]);
  });
}
