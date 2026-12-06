import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createContext, SourceTextModule } from 'node:vm';

const source = await readFile(new URL('../src/input.js', import.meta.url), 'utf8');
const sensorSource = await readFile(new URL('../src/sensor-map.js', import.meta.url), 'utf8');
const DEFAULT_URL = 'ws://localhost:8765/';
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
  await module.link(async () => new SourceTextModule(sensorSource, { context }));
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

test('?wsp 只改本機埠號，優先於其他來源，無效值回到下一順位', async () => {
  const config = { ws_url: CONFIG_URL, ws_port: 9000 };
  const wsp = await createHarness({ search: '?wsp=8766&ws=' + encodeURIComponent(QUERY_URL), config });
  assert.equal(wsp.sockets[0].url, 'ws://localhost:8766/');
  for (const bad of ['0', '65536', 'abc', '80.5', '']) {
    const harness = await createHarness({ search: '?wsp=' + bad, config: { ws_port: 9000 } });
    assert.equal(harness.sockets[0].url, 'ws://localhost:9000/', bad);
  }
  const fromPort = await createHarness({ config: { ws_port: 9001 } });
  assert.equal(fromPort.sockets[0].url, 'ws://localhost:9001/');
  const disabled = await createHarness({ search: '?wsp=8766', config: { ws_url: '' } });
  assert.equal(disabled.sockets[0].url, 'ws://localhost:8766/');
});

test('原始電壓經 sensor-map 換算；逾時訊息歸零；不適用的資料被忽略', async () => {
  const harness = await createHarness({ config: { ws_port: 8765 } });
  const socket = harness.sockets[0];
  const send = data => socket.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(data) }));
  assert.equal(harness.input.wsRaw(), null);
  send({ x: 1.6, y: 1.6, z: 1.93, gyro: 1.35 });
  const level = harness.input.wsRaw();
  assert.ok(Math.abs(level.pitch) < 1e-9 && Math.abs(level.roll) < 1e-9 && level.yaw === 0);
  send({ x: 1.7, y: 1.6, z: 1.93, gyro: 1.45 });
  const tilted = harness.input.wsRaw();
  assert.ok(tilted.pitch > 5 && tilted.yaw > 0, JSON.stringify(tilted));
  send({ x: 'bad', y: true, z: [1], gyro: null });
  assert.equal(JSON.stringify(harness.input.wsRaw()), JSON.stringify(tilted), '不適用的資料不改變狀態');
  send({ pitch: 10, roll: -5, yaw: 3 });
  assert.equal(JSON.stringify(harness.input.wsRaw()), JSON.stringify({ pitch: 10, yaw: 3, roll: -5 }));
  send({ _timeout: true });
  assert.equal(harness.input.wsRaw(), null);
});

test('calibrate 以最近樣本平均為零點，之後只回報相對變化；無資料時不校正', async () => {
  const harness = await createHarness({ config: { ws_port: 8765 } });
  const socket = harness.sockets[0];
  const send = data => socket.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(data) }));
  assert.equal(harness.input.calibrate(), false, '沒有資料不可校正');
  const tilt = { x: 1.7, y: 1.6, z: 1.93, gyro: 1.35 }; // 板子握在抬頭約 10° 的姿勢
  for (let i = 0; i < 5; i++) send(tilt);
  const held = harness.input.wsRaw();
  assert.ok(held.pitch > 5);
  assert.equal(harness.input.calibrate(), true);
  send(tilt);
  assert.equal(harness.input.get().pitch, 0, '校正後同一姿勢視為中立');
  send({ x: 1.8, y: 1.6, z: 1.93, gyro: 1.35 }); // 再多抬頭一些
  assert.ok(harness.input.wsRaw().pitch > held.pitch);
  send({ _timeout: true });
  assert.equal(harness.input.calibrate(), false, '逾時後樣本已清空');
});
