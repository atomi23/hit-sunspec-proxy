// Run from the repo root: node tools/screen_preview_test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: flushPromises } = require('node:timers/promises');

const html = fs.readFileSync(process.argv[2] || 'web/config.html', 'utf8');
const start = "window.addEventListener('hashchange',route);";
const script = html.split(start)[1].split('const scheduleToggle=')[0];

async function run() {
  const frames = [], timers = [];
  let poll, hashchange, click, pixels, taps = 0, show = true;
  const canvas = {
    addEventListener(type, callback) { click = callback; },
    getContext: () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData(img) { pixels = [...img.data]; },
    }),
  };
  vm.runInNewContext(script, {
    document: {
      hidden: false,
      getElementById: id => id === 'scr' ? canvas : { classList: { contains: () => show } },
    },
    window: { addEventListener(type, callback) { hashchange = callback; } },
    setInterval(callback, delay) { assert.equal(delay, 2000); poll = callback; },
    setTimeout(callback, delay) { assert.equal(delay, 400); timers.push(callback); },
    async fetch(url, options) {
      if (url === '/api/display/tap') {
        assert.equal(options.method, 'POST');
        ++taps;
        return;
      }
      assert.equal(url, '/api/screen');
      assert.equal(options.cache, 'no-store');
      return {
        ok: true,
        headers: { get: () => '1' },
        arrayBuffer: () => new Promise((resolve, reject) => frames.push({ resolve, reject })),
      };
    },
  });

  poll();
  await flushPromises();
  poll();
  await flushPromises();
  assert.equal(frames.length, 1, 'periodic poll must not overlap a pending response body');
  frames[0].resolve(new Uint8Array([0xf8, 0]));
  await flushPromises();
  assert.deepEqual(pixels, [255, 0, 0, 255]);
  assert.equal(frames.length, 1, 'skipped periodic poll must not queue a frame');

  poll();
  await flushPromises();
  await click();
  timers.shift()();
  hashchange();
  await flushPromises();
  assert.equal(taps, 1);
  assert.equal(frames.length, 2, 'tap and navigation must wait for the pending frame');
  frames[1].reject(new Error('body interrupted'));
  await flushPromises();
  assert.equal(frames.length, 3, 'queued triggers must start one frame even after a failure');
  frames[2].resolve(new Uint8Array([0, 0x1f]));
  await flushPromises();
  assert.deepEqual(pixels, [0, 0, 255, 255]);
  assert.equal(frames.length, 3, 'queued triggers must coalesce');

  poll();
  await flushPromises();
  hashchange();
  show = false;
  frames[3].resolve(new Uint8Array([0x07, 0xe0]));
  await flushPromises();
  assert.equal(frames.length, 4, 'queued refresh must respect navigation away');
  console.log('Display preview: polling, drawing, queued tap/navigation and failure recovery passed');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
