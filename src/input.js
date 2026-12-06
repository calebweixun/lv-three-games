import { mapSensor } from './sensor-map.js';

const AXES = ['pitch', 'yaw', 'roll'];
const KEY_BINDINGS = {
  pitch: [['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']],
  yaw: [['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']],
  roll: [['KeyQ'], ['KeyE']],
};
const CONTROL_KEYS = new Set(Object.values(KEY_BINDINGS).flat(2));

const MAX_ANGLE = 45;      // 觸控搖桿的滿量角度（度）
const DEADZONE = 3;        // 死區（度），與 WS 一致
const STICK_RADIUS = 60;   // 虛擬搖桿滿量位移（CSS px）
const DEFAULT_WS_PORT = 8765;
const DEFAULT_RECONNECT_MS = 2000;
const CALIBRATE_WINDOW_MS = 500;  // 校正零點取最近這段時間的平均
const CALIBRATE_MIN_SAMPLES = 3;  // 樣本太少（感測器沒在送資料）就不校正

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const deadzone = value => (Math.abs(value) <= DEADZONE ? 0 : value);

/** 埠號必須是 1～65535 的整數字串。 */
function validPort(value) {
  return typeof value === 'string' && /^[0-9]{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
}

function validWebSocketUrl(value) {
  if (typeof value !== 'string' || !/^wss?:\/\//.test(value) || value.includes('#')) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * 建立輸入模組。options 僅供測試注入（假的 window/document/時鐘），一般呼叫不必傳。
 */
export function createInput({
  win = window,
  doc = document,
  now = () => performance.now(),
  useSocket = true,
  config,
  onCalibrate,
} = {}) {
  const pressed = new Set();
  const smoothed = { pitch: 0, yaw: 0, roll: 0 };
  let enabled = true;
  let lastFrame = now();
  let state = 'disconnected';
  let raw = null;
  let socketInput = null;
  // 感測器零點：開始遊戲當下的姿態當作搖桿中心，之後的指令是相對於它的變化量。
  const samples = [];                       // 最近的換算結果（含時間）
  let zero = { pitch: 0, roll: 0, yaw: 0 };

  // ---- 觸控搖桿狀態：只追蹤第一指 ----
  const touch = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
  const canvas = doc.getElementById ? doc.getElementById('game') : null;
  const stickBase = doc.getElementById ? doc.getElementById('stick-base') : null;
  const stickKnob = doc.getElementById ? doc.getElementById('stick-knob') : null;

  win.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || !CONTROL_KEYS.has(event.code)) return;
    if (typeof Element !== 'undefined' && event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (enabled) event.preventDefault();
    pressed.add(event.code);
  });
  // 按 C：以目前感測器姿態重新校正零點（遊戲中也可用）
  win.addEventListener('keydown', event => {
    if (event.code === 'KeyC' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat) onCalibrate?.(api.calibrate());
  });
  win.addEventListener('keyup', event => pressed.delete(event.code));
  win.addEventListener('blur', () => pressed.clear());
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) pressed.clear();
  });

  // ---------------- 觸控搖桿 ----------------

  function setStickVisual(visible) {
    if (!stickBase || !stickKnob) return;
    stickBase.hidden = !visible;
    stickKnob.hidden = !visible;
    if (!visible) return;
    stickBase.style.transform = `translate(${touch.ox}px, ${touch.oy}px) translate(-50%, -50%)`;
    // 搖桿球視覺上限制在圓形底座內
    const dx = touch.x - touch.ox;
    const dy = touch.y - touch.oy;
    const length = Math.hypot(dx, dy);
    const scale = length > STICK_RADIUS ? STICK_RADIUS / length : 1;
    stickKnob.style.transform = `translate(${touch.ox + dx * scale}px, ${touch.oy + dy * scale}px) translate(-50%, -50%)`;
  }

  function releaseTouch() {
    if (touch.id === null) return;
    touch.id = null;
    setStickVisual(false);
  }

  function findTouch(list) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === touch.id) return list[i];
    }
    return null;
  }

  function onTouchStart(event) {
    event.preventDefault(); // 避免捲動、縮放、長按選取
    if (touch.id !== null || !enabled) return;
    const first = event.changedTouches[0];
    if (!first) return;
    touch.id = first.identifier;
    touch.ox = touch.x = first.clientX;
    touch.oy = touch.y = first.clientY;
    setStickVisual(true);
  }

  function onTouchMove(event) {
    event.preventDefault();
    if (touch.id === null) return;
    const point = findTouch(event.changedTouches);
    if (!point) return;
    touch.x = point.clientX;
    touch.y = point.clientY;
    setStickVisual(true);
  }

  function onTouchEnd(event) {
    event.preventDefault();
    if (touch.id !== null && findTouch(event.changedTouches)) releaseTouch();
  }

  if (canvas) {
    const options = { passive: false };
    canvas.addEventListener('touchstart', onTouchStart, options);
    canvas.addEventListener('touchmove', onTouchMove, options);
    canvas.addEventListener('touchend', onTouchEnd, options);
    canvas.addEventListener('touchcancel', onTouchEnd, options);
    canvas.addEventListener('contextmenu', event => event.preventDefault());
  }
  // iOS Safari 的雙指縮放手勢事件
  doc.addEventListener('gesturestart', event => event.preventDefault(), { passive: false });

  /** 搖桿位移換算成指令：水平→yaw，往上拖（dy 為負）→pitch，滿量 ±45° 並套用死區。 */
  function touchValue() {
    if (touch.id === null) return { pitch: 0, yaw: 0 };
    const dx = touch.x - touch.ox;
    const dy = touch.y - touch.oy;
    return {
      yaw: deadzone(clamp(dx / STICK_RADIUS, -1, 1) * MAX_ANGLE),
      pitch: deadzone(clamp(-dy / STICK_RADIUS, -1, 1) * MAX_ANGLE),
    };
  }

  // ---------------- WebSocket ----------------

  let wsUrl = `ws://localhost:${DEFAULT_WS_PORT}/`;
  let reconnectMs = DEFAULT_RECONNECT_MS;

  async function startSocket() {
    let settings = config;
    if (settings === undefined && win.location?.protocol !== 'file:') {
      try {
        const response = await fetch('./config.json', { cache: 'no-store' });
        if (response.ok) settings = await response.json();
      } catch {
        // 設定檔無法讀取或解析時，沿用預設值。
      }
    }
    // 網址優先順序：?wsp=埠號（本機）> ?ws=完整網址 > config.json 的 ws_url > ws_port > 預設 8765
    const params = new URLSearchParams(win.location?.search);
    const queryPort = params.get('wsp');
    const queryUrl = params.get('ws');
    const configuredUrl = settings?.ws_url;
    const configuredPort = settings?.ws_port;
    if (validPort(queryPort)) wsUrl = `ws://localhost:${queryPort}/`;
    else if (validWebSocketUrl(queryUrl)) wsUrl = queryUrl;
    else if (configuredUrl === '' || validWebSocketUrl(configuredUrl)) wsUrl = configuredUrl;
    else if (Number.isInteger(configuredPort) && configuredPort >= 1 && configuredPort <= 65535) {
      wsUrl = `ws://localhost:${configuredPort}/`;
    }
    if (Number.isFinite(settings?.reconnect_ms)) {
      reconnectMs = clamp(settings.reconnect_ms, 500, 30000);
    }
    if (wsUrl !== '') connect();
  }

  function retry() {
    state = 'disconnected';
    socketInput = null;
    setTimeout(connect, reconnectMs);
  }

  function connect() {
    state = 'connecting';
    let socket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      retry();
      return;
    }

    socket.addEventListener('open', () => { state = 'connected'; });
    // 連線錯誤後瀏覽器會送出 close，從同一處排程重試。
    socket.addEventListener('close', retry);
    socket.addEventListener('message', event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      // 中繼器逾時（LabVIEW 停止送資料）：感測器指令歸零。
      if (message && message._timeout === true) {
        raw = null;
        socketInput = null;
        samples.length = 0;
        return;
      }
      // 換算（偏移、公式）在 sensor-map.js；回傳 null 代表這則資料不適用，直接忽略。
      let mapped = null;
      try {
        mapped = mapSensor(message);
      } catch (error) {
        console.warn('sensor-map.js 換算失敗：', error);
      }
      if (!mapped || !AXES.every(axis => Number.isFinite(mapped[axis]))) return;

      const { pitch, yaw, roll } = mapped;
      raw = { pitch, yaw, roll };
      const stamp = now();
      samples.push({ t: stamp, pitch, yaw, roll });
      while (samples.length && stamp - samples[0].t > 2 * CALIBRATE_WINDOW_MS) samples.shift();
      // 保留原始值給 HUD；飛行指令是「相對零點」的變化量，再套用死區與限幅。
      socketInput = {};
      for (const axis of AXES) {
        const value = raw[axis] - zero[axis];
        socketInput[axis] = Math.abs(value) <= 3 ? 0 : Math.max(-90, Math.min(90, value));
      }
    });
  }

  if (useSocket) void startSocket();

  const api = {
    get() {
      const time = now();
      const dt = Math.min((time - lastFrame) / 1000, 0.05);
      lastFrame = time;
      if (!enabled) return { pitch: 0, yaw: 0, roll: 0 };

      // 依實際經過時間平滑，每個軸各自挑選幅度較大的來源（鍵盤 / WS / 觸控搖桿）。
      const alpha = 1 - Math.exp(-6 * dt);
      const pointer = touchValue();
      for (const axis of AXES) {
        const [negative, positive] = KEY_BINDINGS[axis];
        const keyboard = (Number(positive.some(code => pressed.has(code))) - Number(negative.some(code => pressed.has(code)))) * 45;
        const remote = socketInput?.[axis] ?? 0;
        const local = pointer[axis] ?? 0;
        let target = keyboard;
        if (Math.abs(remote) > Math.abs(target)) target = remote;
        if (Math.abs(local) > Math.abs(target)) target = local;
        smoothed[axis] += (target - smoothed[axis]) * alpha;
      }
      return { ...smoothed };
    },
    /**
     * 以最近 0.5 秒的感測器平均姿態作為零點（搖桿中心）。
     * 回傳 true 表示已校正；沒有感測器資料時回傳 false 並保留原零點。
     */
    calibrate() {
      const time = now();
      const recent = samples.filter(sample => time - sample.t <= CALIBRATE_WINDOW_MS);
      if (recent.length < CALIBRATE_MIN_SAMPLES) return false;
      for (const axis of AXES) {
        zero[axis] = recent.reduce((sum, sample) => sum + sample[axis], 0) / recent.length;
      }
      socketInput = { pitch: 0, yaw: 0, roll: 0 };
      return true;
    },
    wsState: () => state,
    wsRaw: () => raw,
    setEnabled(value) {
      if (enabled === value) return;
      enabled = value;
      lastFrame = now();
      if (!enabled) {
        for (const axis of AXES) smoothed[axis] = 0;
        releaseTouch();
      }
    },
  };
  return api;
}
