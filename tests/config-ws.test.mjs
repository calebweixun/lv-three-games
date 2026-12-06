import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createContext, SourceTextModule } from 'node:vm';

const source = await readFile(new URL('../src/input.js', import.meta.url), 'utf8');
const DEFAULT_URL = 'ws://localhost:8080/';
const CONFIG_URL = 'ws://127.0.0.1:18080/';
const QUERY_URL = 'wss://example.test/relay';

async function createHarness({ search = '', protocol = 'http:', config, fetchImpl } = {}) {
  const window = new EventTarget();
  window.location = { search, protocol };
  const sockets = [];
  const timers = [];
  const requests = [];
  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }
  }
  const context = createContext({
    window, document: new EventTarget(), URL, URLSearchParams, WebSocket: FakeSocket,
    fetch: (path, options) => {
      requests.push({ path, cache: options.cache });
      return fetchImpl(path, options);
    },
    setTimeout: (callback, ms) => timers.push({ callback, ms }),
  });
  const module = new SourceTextModule(source, { context });
  await module.link(() => {});
  await module.evaluate();
  let time = 0;
  const input = module.namespace.createInput({ config, now: () => time });
  return {
    input, sockets, timers, requests,
    pressW() {
      const event = new Event('keydown', { cancelable: true });
      Object.defineProperty(event, 'code', { value: 'KeyW' });
      window.dispatchEvent(event);
      time += 50;
      return input.get().pitch;
    },
  };
}

test('查詢參數優先，其次為設定檔，設定尚未載入時不連線', async () => {
  let resolveFetch;
  const fetchImpl = () => new Promise(resolve => { resolveFetch = resolve; });
  const harness = await createHarness({ search: `?ws=${encodeURIComponent(QUERY_URL)}`, fetchImpl });
  assert.deepEqual(harness.requests, [{ path: './config.json', cache: 'no-store' }]);
  assert.equal(harness.sockets.length, 0);
  assert.ok(harness.pressW() > 0, '等待設定時可用鍵盤');
  resolveFetch({ ok: true, json: async () => ({ ws_url: CONFIG_URL, reconnect_ms: 300 }) });
  await setImmediate();
  assert.equal(harness.sockets[0].url, QUERY_URL);
  harness.sockets[0].dispatchEvent(new Event('close'));
  assert.equal(harness.timers[0].ms, 500);
  harness.timers[0].callback();
  assert.equal(harness.sockets[1].url, QUERY_URL);

  const configured = await createHarness({
    fetchImpl: async () => ({ ok: true, json: async () => ({ ws_url: CONFIG_URL, reconnect_ms: 35000 }) }),
  });
  await setImmediate();
  assert.equal(configured.sockets[0].url, CONFIG_URL);
  configured.sockets[0].dispatchEvent(new Event('close'));
  assert.equal(configured.timers[0].ms, 30000);
});

test('無效查詢網址與設定欄位各自回到下一順位', async () => {
  const fallback = await createHarness({ search: '?ws=https://example.test', config: { ws_url: CONFIG_URL } });
  assert.equal(fallback.sockets[0].url, CONFIG_URL);
  for (const ws_url of [42, 'http://example.test/', 'ws://']) {
    const harness = await createHarness({ config: { ws_url, reconnect_ms: '800' } });
    assert.equal(harness.sockets[0].url, DEFAULT_URL);
    harness.sockets[0].dispatchEvent(new Event('close'));
    assert.equal(harness.timers[0].ms, 2000);
  }
});

test('空網址停用連線及重連，鍵盤仍可用，有效查詢參數仍優先', async () => {
  const config = { ws_url: '' };
  const harness = await createHarness({ search: '?ws=', config });
  assert.deepEqual(harness.requests, []);
  assert.equal(harness.input.wsState(), 'disconnected');
  assert.deepEqual(harness.sockets, []);
  assert.deepEqual(harness.timers, []);
  assert.ok(harness.pressW() > 0);
  const override = await createHarness({ search: `?ws=${encodeURIComponent(QUERY_URL)}`, config });
  assert.equal(override.sockets[0].url, QUERY_URL);
});

test('fetch 失敗、404、JSON 解析失敗及 file:// 都使用預設網址', async () => {
  const cases = [
    { fetchImpl: async () => { throw new Error('離線'); } },
    { fetchImpl: async () => ({ ok: false }) },
    { fetchImpl: async () => ({ ok: true, json: async () => JSON.parse('{') }) },
    { protocol: 'file:' },
  ];
  for (const options of cases) {
    const harness = await createHarness(options);
    await setImmediate();
    assert.equal(harness.sockets[0].url, DEFAULT_URL);
    assert.ok(harness.pressW() > 0);
    if (options.protocol === 'file:') assert.deepEqual(harness.requests, []);
  }
});
