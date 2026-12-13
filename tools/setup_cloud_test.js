// With Playwright and Chromium installed: node tools/setup_cloud_test.js [setup.html] [screenshot.png] [plant-edit.png]
// Set CHROME_BIN to use a system Chrome instead of Playwright's Chromium.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const web = join(__dirname, '../web');
const [html = join(web, 'setup.html'), screenshot, plantEditScreenshot] = process.argv.slice(2);
const config = {
  uiLang: 'en', hitHost: '192.168.1.23', hitPollMs: 1000, hitRtuBaud: 9600,
  cloudEnabled: true, batCloud: 1, cloudUser: 'test@example.invalid', batCloudAppId: 'test-app',
};
const hoy = { pending: false, ok: true, msg: 'Signed in, plant 12345', station: '12345' };
const dyn = { pending: false, ok: true, msg: 'Connected to Dyness device' };

test('Setup only shows an access result on the card that requested it', async t => {
  const starts = [], polls = [], finishes = [];
  const results = new Map();
  let ready = false, rejectStart = false, expireResult = false;
  const server = createServer(async (req, res) => {
    const send = (body, type, code = 200) => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(body);
    };
    const json = (body, code) => send(JSON.stringify(body), 'application/json', code);
    const url = new URL(req.url, 'http://localhost');
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /setup': return send(readFileSync(html), 'text/html; charset=utf-8');
      case 'GET /a.css': return send(readFileSync(join(web, 'a.css')), 'text/css');
      case 'GET /api/config': return json(config);
      case 'GET /api/status': return json({ ethOk: true, board: 'WT32-ETH01' });
      case 'POST /api/cloud/test':
      case 'POST /api/setup/finish': {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        if (url.pathname === '/api/setup/finish') {
          finishes.push(body);
          return json({ ok: true });
        }
        const { kind, cloudStationId } = body;
        starts.push(kind);
        if (rejectStart) return json({ ok: false }, 409);
        const id = starts.length;
        results.set(String(id), kind !== 'hoymiles' ? dyn : cloudStationId
          ? { ...hoy, station: cloudStationId, msg: `Signed in, plant ${cloudStationId}` } : hoy);
        return json({ ok: true, pending: true, id });
      }
      case 'GET /api/cloud/test/result': {
        const id = url.searchParams.get('id');
        polls.push(id);
        // Unkeyed readers on main both see the first completion, even after a second POST.
        const result = id === null ? hoy : results.get(id);
        if (!result || expireResult) return json({ ok: false }, 404);
        return json(ready ? result : { pending: true, ok: false });
      }
      default: return send('', 'text/plain', 404);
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
  const page = await browser.newPage({ viewport: { width: 850, height: 1280 } });
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}/setup`);
  for (const step of ['s_mode', 's_access', 's_feat', 's_inv']) {
    await page.locator('#' + step).getByRole('button', { name: 'Next', exact: true }).click();
  }
  await page.locator('#cloudPass').fill('dummy-hoymiles');
  await page.locator('#batCloudSecret').fill('dummy-dyness');
  await page.evaluate(() => {
    const run = window.cloudTest;
    window.cloudTests = {};
    window.cloudTest = kind => { window.cloudTests[kind] = run(kind); };
  });
  const hoyButton = page.locator('#x_cloud').getByRole('button', { name: 'Test access' });
  const dynButton = page.locator('#x_dyness').getByRole('button', { name: 'Test access' });
  const hoyMsg = page.locator('#msg_hoymiles'), dynMsg = page.locator('#msg_akku');

  await hoyButton.click();
  const disabled = [await hoyButton.isDisabled(), await dynButton.isDisabled()];
  await dynButton.click({ force: true });
  ready = true;
  await page.evaluate(() => Promise.all(Object.values(window.cloudTests)));
  if (screenshot) await page.screenshot({ path: screenshot });

  t.diagnostic(`POSTs: ${starts.join(', ')} | Hoymiles: ${await hoyMsg.textContent()} | Dyness: ${await dynMsg.textContent() || '(blank)'}`);
  assert.equal(await dynMsg.textContent(), '', 'Dyness must not show the Hoymiles result');
  assert.deepEqual(disabled, [true, true], 'both buttons must be disabled while a test is pending');
  assert.deepEqual(starts, ['hoymiles']);
  assert.equal(await hoyMsg.textContent(), 'Access works (Signed in, plant 12345)');
  assert.deepEqual([...new Set(polls)], ['1']);
  assert.equal(await page.locator('#cloudStationId').inputValue(), '12345');

  rejectStart = true;
  const pollsBefore = polls.length;
  await dynButton.click();
  await page.evaluate(() => window.cloudTests.akku);
  assert.equal(await dynMsg.textContent(), 'An access test is already running. Try again in a moment.');
  assert.equal(polls.length, pollsBefore, 'a rejected test must not poll any prior result');
  assert.equal(await hoyButton.isEnabled(), true);

  rejectStart = false;
  expireResult = true;
  await dynButton.click();
  await page.evaluate(() => window.cloudTests.akku);
  assert.equal(await dynMsg.textContent(), 'The test result is no longer available. Test access again.');
  assert.deepEqual(polls.slice(pollsBefore), ['3']);

  expireResult = false;
  await dynButton.click();
  await page.evaluate(() => window.cloudTests.akku);
  assert.equal(await dynMsg.textContent(), 'Access works (Connected to Dyness device)');
  assert.equal(await hoyMsg.textContent(), 'Access works (Signed in, plant 12345)');
  assert.equal(await page.locator('#cloudStationId').inputValue(), '12345');
  assert.deepEqual(polls.slice(pollsBefore), ['3', '4']);

  await t.test('Expert Setup keeps and saves plant edits made during Test access', async () => {
    await page.reload();
    await page.locator('#m_pro').click();
    for (const step of ['s_mode', 's_access', 's_feat', 's_inv']) {
      await page.locator('#' + step).getByRole('button', { name: 'Next', exact: true }).click();
    }
    await page.locator('#cloudPass').fill('dummy-hoymiles');
    await page.locator('#batCloudSecret').fill('dummy-dyness');
    const station = page.locator('#cloudStationId');
    const waitForTest = () => page.waitForFunction(() => !document.querySelector('#test_hoymiles').disabled);
    assert.equal(await station.inputValue(), '');
    await hoyButton.click();
    await waitForTest();
    assert.equal(await station.inputValue(), '12345', 'an unchanged blank plant must still be auto-filled');
    assert.equal(await hoyMsg.textContent(), 'Access works (Signed in, plant 12345)');

    await station.fill('11111');
    const messageAfterEdit = await hoyMsg.textContent();
    ready = false;
    const pending = page.waitForResponse(r => r.url().includes('/api/cloud/test/result?'));
    await hoyButton.click();
    assert.equal((await (await pending).json()).pending, true);
    await station.fill('22222');
    ready = true;
    await waitForTest();
    if (plantEditScreenshot) await page.screenshot({ path: plantEditScreenshot });
    const plantInField = await station.inputValue();
    await page.locator('#s_data').getByRole('button', { name: 'Next', exact: true }).click();
    const finish = page.waitForResponse(r => r.url().endsWith('/api/setup/finish'));
    await page.locator('#s_done button[onclick="finish()"]').click();
    await finish;
    assert.deepEqual([plantInField, finishes[0]?.cloudStationId], ['22222', '22222'],
      'the edited plant must remain in the field and be sent by Finish');
    assert.equal(messageAfterEdit, '', 'editing tested inputs must clear previous feedback');
    assert.equal(await hoyMsg.textContent(), '', 'stale access feedback must not be shown');
  });
});
