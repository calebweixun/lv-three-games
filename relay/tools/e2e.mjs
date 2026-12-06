import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { attitudeToVolts } from './sim-t10a.mjs';

const HOST = '127.0.0.1';
const UDP_PORT = 15005;
const HTTP_PORT = 18080;
const ORIGIN = `http://${HOST}:${HTTP_PORT}`;
const STATUS = `${ORIGIN}/status`;
const LEVEL = { pitch: 0, roll: 0, yawRate: 0 };

function openWebSocket() {
  const key = randomBytes(16).toString('base64');
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  return new Promise((resolve, reject) => {
    const req = request(ORIGIN, { headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', Origin: ORIGIN,
      'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': key,
    } });
    req.on('upgrade', (res, socket, head) => {
      if (res.statusCode !== 101 || res.headers['sec-websocket-accept'] !== accept) {
        socket.destroy();
        reject(new Error('WebSocket 握手回應無效'));
        return;
      }
      resolve({ socket, head });
    });
    req.on('response', res => {
      res.resume();
      reject(new Error(`WebSocket 握手遭拒：HTTP ${res.statusCode}`));
    });
    req.on('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('WebSocket 握手逾時')));
    req.end();
  });
}

function readFrames(socket, head, arrivedAt) {
  const messages = [];
  let failure;
  let pending = Buffer.alloc(0);
  function parse(chunk) {
    try {
      pending = Buffer.concat([pending, chunk]);
      // 中繼每則訊息只送三個數字，JSON 足以放在一個短文字框架。
      while (pending.length >= 2) {
        assert.equal(pending[0], 0x81, '預期收到完整的文字框架');
        const size = pending[1];
        assert.ok(size < 126, '預期收到未遮罩的短框架');
        if (pending.length < size + 2) break;
        const message = JSON.parse(pending.subarray(2, size + 2).toString('utf8'));
        assert.deepEqual(Object.keys(message).sort(), ['pitch', 'roll', 'yaw']);
        assert.ok(Object.values(message).every(Number.isFinite), '所有輸出須為有限數字');
        arrivedAt.set(message, performance.now());
        messages.push(message);
        pending = pending.subarray(size + 2);
      }
    } catch (error) {
      failure ??= error;
      socket.destroy();
    }
  }
  socket.on('data', parse);
  socket.on('error', error => { failure ??= error; });
  socket.on('end', () => { failure ??= new Error('中繼關閉了 WebSocket'); });
  parse(head);
  return () => {
    if (failure) throw failure;
    return messages;
  };
}

async function waitFor(find, label, timeout = 2000) {
  const deadline = performance.now() + timeout;
  do {
    const result = await find();
    if (result) return result;
    await delay(15);
  } while (performance.now() < deadline);
  throw new Error(`等待${label}逾時`);
}

function startSim(scenario, duration) {
  return spawn(process.execPath, [
    fileURLToPath(new URL('./sim-t10a.mjs', import.meta.url)),
    '--scenario', scenario, '--host', HOST, '--port', String(UDP_PORT), '--duration', String(duration),
  ], { stdio: 'inherit', windowsHide: true });
}

async function testSim(scenario, duration, check) {
  const child = startSim(scenario, duration);
  const finished = once(child, 'close');
  try {
    const [[code]] = await Promise.all([finished, check()]);
    assert.equal(code, 0, `${scenario} 模擬器應正常結束`);
  } finally {
    child.kill();
    await finished;
  }
}

async function statusPage() {
  const response = await fetch(STATUS, { signal: AbortSignal.timeout(1000) });
  assert.equal(response.status, 200);
  return response.text();
}

const near = (value, expected, tolerance) => Math.abs(value - expected) <= tolerance;
const neutral = message => Object.values(message).every(value => value === 0);
const temporary = await mkdtemp(join(tmpdir(), 'labrelay-e2e-'));
let relay;
let relayClosed;
let relayLog = '';
let socket;
let udp;

try {
  const executable = join(temporary, 'LabRelay.exe');
  const dist = new URL('../dist/', import.meta.url);
  const config = JSON.parse(await readFile(new URL('relay.json', dist), 'utf8'));
  Object.assign(config, { udp_port: UDP_PORT, http_port: HTTP_PORT, allowed_origins: [ORIGIN] });
  await copyFile(new URL('LabRelay.exe', dist), executable);
  await writeFile(join(temporary, 'relay.json'), JSON.stringify(config));
  relay = spawn(executable, [], { cwd: temporary, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  relayClosed = once(relay, 'close');
  relay.on('error', error => { relayLog += error.message; });
  relay.stderr.on('data', chunk => { relayLog += chunk; });
  // 等待這次啟動的中繼完成監聽，避免誤測占用測試埠的其他程式。
  await waitFor(() => {
    if (relay.exitCode !== null) throw new Error('中繼啟動失敗');
    return relayLog.includes(`127.0.0.1:${UDP_PORT}`) && relayLog.includes(`localhost:${HTTP_PORT}/status`);
  }, '中繼啟動', 5000);
  const connection = await openWebSocket();
  socket = connection.socket;
  const arrivedAt = new WeakMap();
  const frames = readFrames(socket, connection.head, arrivedAt);
  await waitFor(() => frames()[0], '初始 WebSocket 訊息');

  udp = createSocket('udp4');
  const cases = [
    ['水平', LEVEL, message => Object.values(message).every(value => near(value, 0, 1))],
    ['抬頭 +30°', { pitch: 30 }, message => near(message.pitch, 30, 3)],
    ['低頭 -30°', { pitch: -30 }, message => near(message.pitch, -30, 3)],
    ['右傾 +35°', { roll: 35 }, message => near(message.roll, 35, 3)],
    ['左傾 -35°', { roll: -35 }, message => near(message.roll, -35, 3)],
    ['右轉 +40°/s', { yawRate: 40 }, message => message.yaw > 0 && message.yaw <= 90],
    ['左轉 -40°/s', { yawRate: -40 }, message => message.yaw < 0 && message.yaw >= -90],
  ];
  for (const [label, attitude, check] of cases) {
    const volts = attitudeToVolts({ ...LEVEL, ...attitude });
    assert.ok(volts.every(value => value >= 0 && value <= 10), `${label}電壓超出 0～10 V`);
    const packet = volts.map(value => value.toFixed(4)).join(',');
    const index = frames().length;
    await new Promise((resolve, reject) => udp.send(packet, UDP_PORT, HOST, error => error ? reject(error) : resolve()));
    const message = await waitFor(() => frames()[index], label);
    assert.ok(check(message), `${label}輸出不符：${JSON.stringify(message)}`);
    console.log(`通過 ${label}｜${JSON.stringify(message)}`);
  }
  console.log('通過 7 組姿態電壓皆在 0～10 V');

  const beforeBad = frames().length;
  await testSim('bad', 1.1, async () => {
    await waitFor(() => frames().length > beforeBad + 1, 'bad 情境輸出');
  });
  const invalid = Number((await statusPage()).match(/<dt>錯誤封包<\/dt><dd>(\d+)<\/dd>/)?.[1]);
  assert.ok(invalid > 0, '狀態頁應記錄錯誤封包');
  frames();
  console.log(`通過 bad｜狀態頁錯誤封包 ${invalid} 筆`);

  const beforeDropout = frames().length;
  let quietMs;
  await testSim('dropout', 6.4, async () => {
    const pitched = message => near(message.pitch, 30, 3);
    const first = await waitFor(() => {
      const index = frames().findIndex((message, i) => i >= beforeDropout && pitched(message));
      return index < 0 ? null : index + 1;
    }, 'dropout 中斷前抬頭');
    const expired = await waitFor(() => {
      const index = frames().findIndex((message, i) => i >= first && neutral(message));
      return index < 0 ? null : index + 1;
    }, 'dropout 中斷後歸零', 6500);
    const messages = frames();
    quietMs = arrivedAt.get(messages[expired - 1]) - arrivedAt.get(messages[expired - 2]);
    // 用客戶端收訊時間估算，預留 25 ms 給作業系統排程與封包轉送。
    assert.ok(quietMs >= config.timeout_ms - 25, `中繼過早歸零：${Math.round(quietMs)} ms`);
    assert.match(await statusPage(), /已逾時，使用中立值/);
    await waitFor(() => frames().slice(expired).some(pitched), 'dropout 恢復傳送');
  });
  console.log(`通過 dropout｜逾時設定 ${config.timeout_ms} ms，約 ${Math.round(quietMs)} ms 後三軸歸零，恢復傳送後更新`);
  console.log(`通過全部 ${frames().length} 筆 WebSocket 訊息皆為合法 JSON，且只有 pitch、roll、yaw 三個有限數字`);
} catch (error) {
  console.error(error);
  if (relayLog) console.error(relayLog.trim());
  process.exitCode = 1;
} finally {
  socket?.destroy();
  udp?.close();
  relay?.kill();
  await relayClosed?.catch(() => {});
  await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
