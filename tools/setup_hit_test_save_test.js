// With Playwright and Chromium installed: node tools/setup_hit_test_save_test.js [setup.html] [save.png] [timeout.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'setup.html'), screenshot, timeoutScreenshot] = process.argv.slice(2);
const assets = {
  '/setup': ['text/html; charset=utf-8', readFileSync(html)],
  '/a.css': ['text/css', readFileSync(join(web, 'a.css'))],
};
const oldIp = '192.168.1.23', newIp = '192.168.1.24';

for (const { failure, lang = 'en', next = 'Next', run = 'Test connection', error, success, pollResult } of [
  { failure: 'HTTP 500', lang: 'en', next: 'Next', run: 'Test connection',
    error: 'Saving failed.', success: 'Inverter responds: 2345 W solar, charge 56 %' },
  { failure: 'network disconnect', lang: 'de', next: 'Weiter', run: 'Verbindung testen',
    error: 'Speichern fehlgeschlagen.', success: 'Wechselrichter antwortet: 2345 W PV, Ladestand 56 %' },
  { pollResult: 'timeout', error: 'Timed out waiting for the poll to finish. Try again.' },
  { pollResult: 'completed failure', error: 'No response. Check the IP address and the network.' },
  { pollResult: 'rejected request', error: 'Could not start the poll.' },
]) {
  const name = failure ? `stops on ${failure} and can retry` : `reports ${pollResult} without stale HIT data`;
  test(`setup connection test ${name}`, async t => {
    const config = { hitHost: oldIp, gatewayEnabled: true, setupComplete: false, uiLang: lang };
    const status = {
      board: 'WT32-ETH01', hasDisplay: false, ethOk: true,
      hitPollsDone: 1, hitOk: true, pvW: 1234, soc: 56,
    };
    const requests = [];
    let rejectSave = true;
    let pollStatusReads = 0;
    let pollRequested = false;
    const server = createServer(async (req, res) => {
      const json = (data, code = 200) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      switch (`${req.method} ${req.url}`) {
        case 'GET /api/config': return json(config);
        case 'GET /api/status':
          if (pollRequested) pollStatusReads++;
          return json(status);
        case 'POST /api/config': {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks));
          if (failure === 'HTTP 500' && rejectSave) {
            rejectSave = false;
            requests.push(`POST /api/config (${body.hitHost}) → ${failure}`);
            return json({ ok: false, error: 'Not enough memory.' }, 500);
          }
          requests.push(`POST /api/config (${body.hitHost}) → HTTP 200`);
          Object.assign(config, body);
          return json({ ok: true });
        }
        case 'POST /api/poll':
          requests.push(`POST /api/poll (${config.hitHost})`);
          pollRequested = true;
          if (pollResult !== 'timeout') {
            status.hitPollsDone++;
            status.pvW = config.hitHost === newIp ? 2345 : 1234;
          }
          if (pollResult === 'completed failure') status.hitOk = false;
          if (pollResult === 'rejected request') return json({ ok: false }, 503);
          return json({ ok: true });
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
    const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
    page.setDefaultTimeout(5000);
    if (failure === 'network disconnect') {
      await page.route('**/api/config', route => {
        const req = route.request();
        if (req.method() !== 'POST' || !rejectSave) return route.continue();
        rejectSave = false;
        requests.push(`POST /api/config (${req.postDataJSON().hitHost}) → ${failure}`);
        return route.abort('internetdisconnected');
      });
    }
    await page.goto(`http://127.0.0.1:${server.address().port}/setup`);
    for (const step of ['s_mode', 's_access', 's_feat']) {
      await page.locator('#' + step).getByRole('button', { name: next, exact: true }).click();
    }
    const ip = page.locator('#hitHost');
    assert.equal(await ip.inputValue(), oldIp);
    await ip.fill(newIp);
    // Observe completion so the negative assertion cannot race the real click handler.
    await page.evaluate(() => {
      const testHit = window.testHit;
      window.testHit = () => { window.hitTestDone = testHit().then(() => null, String); };
    });
    const button = page.getByRole('button', { name: run, exact: true });
    const msg = page.locator('#hitMsg');
    const clickTest = async () => {
      await button.click();
      return page.evaluate(() => window.hitTestDone);
    };
    if (pollResult) {
      assert.equal(await clickTest(), null);
      if (pollResult === 'timeout' && timeoutScreenshot) await page.screenshot({ path: timeoutScreenshot });
      t.diagnostic([...requests, `Status reads after poll request: ${pollStatusReads}`, `Wizard: ${await msg.textContent()}`].join(' | '));
      assert.deepEqual(requests, [`POST /api/config (${newIp}) → HTTP 200`, `POST /api/poll (${newIp})`]);
      assert.equal(await ip.inputValue(), newIp);
      assert.equal(await msg.textContent(), error);
      assert.equal(await msg.locator('.bad').count(), 1);
      assert.equal(await msg.locator('.ok').count(), 0);
      if (pollResult === 'timeout') assert.equal(pollStatusReads, 30);
      if (pollResult === 'rejected request') assert.equal(pollStatusReads, 0);
      return;
    }
    const rejectedSave = await clickTest();
    if (failure === 'HTTP 500' && screenshot) await page.screenshot({ path: screenshot });
    t.diagnostic([...requests, `Wizard: ${await msg.textContent()}`, ...(rejectedSave ? [rejectedSave] : [])].join(' | '));
    const rejectedRequests = [`POST /api/config (${newIp}) → ${failure}`];
    assert.deepEqual(requests, rejectedRequests, 'A failed save must not poll the old inverter');
    assert.equal(rejectedSave, null);
    assert.equal(await msg.locator('.bad').textContent(), error);
    assert.equal(await ip.inputValue(), newIp);

    assert.equal(await clickTest(), null);
    assert.deepEqual(requests, [...rejectedRequests,
      `POST /api/config (${newIp}) → HTTP 200`, `POST /api/poll (${newIp})`,
    ]);
    assert.equal(await msg.locator('.ok').textContent(), success);
    t.diagnostic(`${requests.slice(-2).join(' | ')} | Wizard: ${success}`);
  });
}
