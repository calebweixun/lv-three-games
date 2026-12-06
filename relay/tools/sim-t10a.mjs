import { createSocket } from 'node:dgram';
import { parseArgs } from 'node:util';

const RAD = Math.PI / 180;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function attitudeToVolts({ pitch, roll, yawRate }) {
  const p = pitch * RAD;
  const r = roll * RAD;
  // 機體座標取 X 向前、Y 向右、Z 向下。正 pitch 抬頭、正 roll 右側下沉。
  // 將向下的 1g 投影到機體三軸，得到 (-sin p, cos p sin r, cos p cos r)。
  // 模擬板子的 AI4 極性取機體 X 的反向，讓預設 relay 的 atan2(X, hypot(Y, Z)) 在抬頭時為正。
  // AI5、AI6 沿機體 Y、Z；從上方看順時針右轉為正，AI1 電壓隨正 yawRate 升高。
  // 採用 0.00875 V/(度/秒) 模擬陀螺儀，讓 ±40 度/秒對應約 1.00～1.70 V。
  return [
    1.6 + 0.33 * Math.sin(p),
    1.6 + 0.33 * Math.cos(p) * Math.sin(r),
    1.6 + 0.33 * Math.cos(p) * Math.cos(r),
    clamp(1.35 + 0.00875 * yawRate, 0, 2),
  ].map(volts => clamp(volts, 0, 10));
}

const LEVEL = { pitch: 0, roll: 0, yawRate: 0 };
const AXES = Object.keys(LEVEL);
// 各姿態變化段用平滑插值；同一姿態的相鄰兩幀代表保持不動。
const DEMO = [
  [0, LEVEL], [2, LEVEL], [4, { pitch: 30 }], [5, { pitch: 30 }], [6, LEVEL],
  [7.5, { pitch: -30 }], [8.5, { pitch: -30 }], [9.5, LEVEL],
  [11, { roll: 35 }], [12, { roll: 35 }], [13, LEVEL],
  [14.5, { roll: -35 }], [15.5, { roll: -35 }], [16.5, LEVEL],
  [17, { yawRate: 40 }], [18.5, { yawRate: 40 }], [19, LEVEL],
  [20, { yawRate: -40 }], [21.5, { yawRate: -40 }], [22, LEVEL], [24, LEVEL],
];

function demoAttitude(seconds) {
  const time = seconds % 24;
  const next = DEMO.findIndex(([at]) => at > time);
  const [start, from] = DEMO[next - 1];
  const [end, to] = DEMO[next];
  const t = (time - start) / (end - start);
  const weight = t * t * (3 - 2 * t);
  return Object.fromEntries(AXES.map(axis => {
    const initial = from[axis] ?? 0;
    return [axis, initial + ((to[axis] ?? 0) - initial) * weight];
  }));
}

function sweepAttitude(time) {
  return {
    pitch: 30 * Math.sin(2 * Math.PI * time / 7),
    roll: 35 * Math.sin(2 * Math.PI * time / 9),
    yawRate: 40 * Math.sin(2 * Math.PI * time / 5),
  };
}

function adcNoise() {
  // Box–Muller 產生高斯雜訊，標準差 2.5 mV，限制在 ±5 mV。
  const normal = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  return clamp(normal * 0.0025, -0.005, 0.005);
}

function voltagePacket(attitude) {
  return attitudeToVolts(attitude).map((volts, index) => {
    const sensorMax = index === 3 ? 2 : 3.3;
    return clamp(volts + adcNoise(), 0, sensorMax).toFixed(4);
  }).join(',');
}

const BAD_PACKETS = ['1.6000,1.6000', 'NaN,1.6000,1.9300,1.3500', '',
  '1.6000,1.6000,1.9300,1.3500\n1.6000,1.6000,1.9300,1.3500'];
const KEYS = {
  w: ['pitch', 30], s: ['pitch', -30], a: ['roll', -35], d: ['roll', 35],
  q: ['yawRate', -40], e: ['yawRate', 40],
};

function run() {
  const { values } = parseArgs({ options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '5005' },
    scenario: { type: 'string', default: 'demo' },
    duration: { type: 'string' },
    rate: { type: 'string', default: '50' },
  } });
  const { host, scenario } = values;
  const port = Number(values.port);
  const rate = Number(values.rate);
  const duration = Number(values.duration);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('請指定有效的主機與埠號');
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1000 || 1000 / rate > 2 ** 31 - 1) {
    throw new Error('--rate 超出 Node 計時器支援的範圍');
  }
  if (values.duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) {
    throw new Error('--duration 須為正數（秒）');
  }
  if (!['idle', 'demo', 'sweep', 'bad', 'dropout', 'keys'].includes(scenario)) throw new Error(`未知情境：${scenario}`);
  const keyboard = scenario === 'keys';
  if (keyboard && !process.stdin.isTTY) throw new Error('keys 情境需要支援 raw mode 的互動終端機');

  const socket = createSocket('udp4');
  const held = new Map();
  const start = performance.now();
  let packets = 0;
  let timer;
  let endTimer;
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(endTimer);
    if (keyboard) {
      process.stdin.setRawMode(false);
      process.stdin.pause();
    }
    socket.close();
  }

  socket.on('error', error => {
    console.error(error.message);
    process.exitCode = 1;
    stop();
  });
  process.once('SIGINT', stop);
  if (keyboard) {
    process.stdin.setRawMode(true);
    process.stdin.on('data', chunk => {
      for (const key of chunk.toString().toLowerCase()) {
        if (key === '\x03') return stop();
        if (!Object.hasOwn(KEYS, key)) continue;
        const now = performance.now();
        // 終端機只送按下和重複字元。首發留時間等系統重複，之後用短逾時推估放開。
        const repeating = (held.get(key) ?? 0) > now;
        held.set(key, now + (repeating ? 150 : 600));
      }
    });
  }

  console.log(`情境 ${scenario}｜UDP ${host}:${port}｜${rate} Hz｜加速規 0～3.3 V、陀螺儀 0～2.0 V（AI 範圍 0～10 V）`);

  function send() {
    const now = performance.now();
    const seconds = (now - start) / 1000;
    if (seconds >= duration) return stop();
    if (scenario === 'dropout' && seconds % 6 >= 5) return;
    let attitude = LEVEL;
    if (scenario === 'demo' || scenario === 'bad') attitude = demoAttitude(seconds);
    if (scenario === 'sweep') attitude = sweepAttitude(seconds);
    if (scenario === 'dropout') attitude = { ...LEVEL, pitch: 30 };
    if (keyboard) {
      attitude = { ...LEVEL };
      for (const [key, until] of held) {
        if (until <= now) {
          held.delete(key);
          continue;
        }
        const [axis, value] = KEYS[key];
        attitude[axis] += value;
      }
    }
    packets++;
    const packet = scenario === 'bad' && packets % 10 === 0
      ? BAD_PACKETS[(packets / 10 - 1) % BAD_PACKETS.length]
      : voltagePacket(attitude);
    socket.send(Buffer.from(packet), port, host);
  }

  timer = setInterval(send, 1000 / rate);
  // 低傳送頻率也要依指定時間結束。超出 Node 單次計時上限時由傳送迴圈檢查。
  if (duration * 1000 <= 2 ** 31 - 1) endTimer = setTimeout(stop, duration * 1000);
  send();
}

if (import.meta.main) {
  try {
    run();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
