// With Playwright and Chromium installed: node tools/config_knx_pa_test.js [web-dir] [screenshot.png]
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const [web = join(__dirname, '../web'), screenshot] = process.argv.slice(2);
const assets = {
  '/config': ['text/html; charset=utf-8', readFileSync(join(web, 'config.html'))],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
  '/b.js': ['text/javascript', readFileSync(join(web, 'b.js'))],
};

test('Invalid KNX source addresses match the group warning and block save', async t => {
  const config = {
    hitPollMs: 1000, hitRtuBaud: 9600, knxEnabled: true, knxPa: '1.1.240',
    knxPublishMs: 5000, knxOnlyOnChange: true, knxMinDeltaW: 10,
    knxCh: [{ ena: true, ga: '1/1/1', dpt: 14056 }],
  };
  const posts = [];
  const server = createServer(async (req, res) => {
    const json = data => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    switch (req.method + ' ' + req.url) {
      case 'GET /api/config': return json(config);
      case 'GET /api/status': return json({ setupComplete: true, uiLang: 'de', board: 'WT32-ETH01' });
      case 'GET /api/knx/meta':
        return json({ points: [{ id: 'pv_w', label: 'PV Leistung', kind: 'PowerW', dpt: 14056 }] });
      case 'GET /api/tls': return json({});
      case 'POST /api/config': {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        posts.push(body);
        Object.assign(config, body);
        return json({ ok: true });
      }
      default: {
        const asset = req.method === 'GET' && assets[req.url];
        res.writeHead(asset ? 200 : 404, asset ? { 'Content-Type': asset[0] } : {});
        return res.end(asset ? asset[1] : undefined);
      }
    }
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1050, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/config#knx');
  const pa = page.locator('[name=knxPa]');
  const ga = page.locator('[data-knx=g]').first();
  const save = page.getByRole('button', { name: 'Speichern', exact: true });
  const border = field => field.evaluate(el => getComputedStyle(el).borderTopColor);
  await ga.fill('32/1/1');
  await pa.fill('1.1.300');
  await page.evaluate(() => {
    const save = window.save;
    window.save = () => { window.knxSaveDone = save(); };
  });
  await save.click();
  const saved = await page.evaluate(() => window.knxSaveDone);
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    const fields = document.querySelectorAll('[name=knxPa], [data-knx=g]');
    await Promise.allSettled([...fields].flatMap(el => el.getAnimations().map(a => a.finished)));
  });
  if (screenshot) await page.screenshot({ path: screenshot });
  assert.equal(await border(pa), await border(ga));
  assert.equal(await pa.getAttribute('class'), 'bad-ga');
  assert.equal(saved, false);
  assert.equal(await page.locator('#saved').textContent(), 'Ungültige physische KNX-Sendeadresse');
  assert.equal(posts.length, 0);

  for (const invalid of ['1.1.1x', '1.1.240.5', ' 1.1.1', '16.1.1', '1.16.1', '000015.00015.255']) {
    await pa.fill(invalid);
    assert.equal(await pa.getAttribute('class'), 'bad-ga', invalid);
  }
  for (const valid of ['', '0.0.0', '15.15.255', '01.01.001', '00015.00015.255', '001.001.001']) {
    await pa.fill(valid);
    assert.notEqual(await pa.getAttribute('class'), 'bad-ga', valid);
  }
  await save.click();
  assert.equal(await page.evaluate(() => window.knxSaveDone), true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].knxPa, '001.001.001');
  assert.equal(posts[0].knxCh[0].ga, '32/1/1');

  Object.assign(config, { knxEnabled: false, knxPa: '1.1.300' });
  await page.goto('http://127.0.0.1:' + server.address().port + '/config#features');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[name=knxPa]').value === '1.1.300');
  const feature = page.locator('[data-feat=knxEnabled]');
  const change = page.locator('[data-feat=mqttEnabled]');
  await change.check();
  await Promise.all([page.waitForResponse(res => res.request().method() === 'POST' &&
    new URL(res.url()).pathname === '/api/config'), save.click()]);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].knxEnabled, false);
  assert.equal(posts[1].knxPa, '1.1.300');
  assert.equal(posts[1].mqttEnabled, true);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[name=knxPa]').value === '1.1.300');
  await feature.check();
  await save.click();
  await page.waitForFunction(() => document.getElementById('saved').textContent ===
    'Ungültige physische KNX-Sendeadresse');
  assert.equal(posts.length, 2);

  await feature.uncheck();
  await page.evaluate(() => { location.hash = 'knx'; });
  await pa.fill('000015.00015.2550');
  await save.click();
  assert.equal(await page.locator('#saved').textContent(), 'Ungültige physische KNX-Sendeadresse');
  assert.equal(await pa.getAttribute('class'), 'bad-ga');
  assert.equal(posts.length, 2);
});
