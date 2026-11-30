// With Playwright and Chromium installed: node tools/config_hit_write_test.js [config.html] [failure.png]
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
