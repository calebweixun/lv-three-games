import { createWorld } from './world.js';
import { createSpawner } from './spawner.js';
import { createInput } from './input.js';
import { createUI } from './ui.js';
import { loadBoard, saveScore, downloadJson } from './leaderboard.js';
import { unlockAudio, playSfx, setStorm } from './audio.js';

const BOUNDS = { x: 14, y: 8 };
// 血量、速度成長、生成節奏與得分倍率集中在這裡，方便調整每種難度。
const DIFFICULTY = {
  easy: {
    hp: 5, baseSpeed: 24, rampPerSec: 0.004, maxSpeedScale: 1.8,
    startInterval: 1.5, minInterval: 0.8, rampSeconds: 150,
    startObstacleRatio: 0.45, maxObstacleRatio: 0.6, scoreMultiplier: 0.8,
    startMissile: 0.2, maxMissile: 0.45, homingSpeed: 7, salvo: 0.1,
    turbulence: null, // 簡單難度沒有亂流
  },
  normal: {
    hp: 3, baseSpeed: 30, rampPerSec: 0.007, maxSpeedScale: 2.3,
    startInterval: 1.1, minInterval: 0.55, rampSeconds: 110,
    startObstacleRatio: 0.55, maxObstacleRatio: 0.75, scoreMultiplier: 1,
    startMissile: 0.35, maxMissile: 0.65, homingSpeed: 9, salvo: 0.3,
    turbulence: { minGap: 12, maxGap: 20, duration: 6, strength: 10, sluggish: 0.3, kick: 1.1, fogFar: 150 },
  },
  hard: {
    hp: 2, baseSpeed: 38, rampPerSec: 0.011, maxSpeedScale: 2.8,
    startInterval: 0.85, minInterval: 0.4, rampSeconds: 80,
    startObstacleRatio: 0.65, maxObstacleRatio: 0.85, scoreMultiplier: 1.5,
    startMissile: 0.5, maxMissile: 0.8, homingSpeed: 11, salvo: 0.5,
    turbulence: { minGap: 7, maxGap: 11, duration: 9, strength: 16, sluggish: 0.5, kick: 1.5, fogFar: 105 },
  },
};
const TURBO_DURATION = 5;
const DEG_TO_RAD = Math.PI / 180;

const world = createWorld(document.getElementById('game'));
const spawner = createSpawner(world.scene);
// C 鍵校正時在畫面上顯示提示（ui 在下一行建立，回呼執行時已存在）
const input = createInput({
  onCalibrate: ok => ui.showToast(ok ? '已校正零點' : '沒有感測器資料，無法校正'),
});
const ui = createUI();
const { plane } = world;

let state = 'menu';
let menuTime = 0;
let elapsed = 0;
let score = 0;
let turboRemaining = 0;
let shield = false;
let fov = 70;
let gameOverDelay = 0;
let activeResult = null;
let previousFrame;
let difficultyKey = ui.getDifficulty();
let difficulty = DIFFICULTY[difficultyKey];
let hp = difficulty.hp;
let invulnerableUntil = 0;
let flashUntil = 0;
// 亂流：每隔一段時間來一陣，期間飛機會被隨機推擠（強度、頻率依難度）
const turbulence = {
  nextAt: Infinity, until: 0, startedAt: 0, nextKick: 0, phase: [0, 0, 0, 0],
  push: { x: 0, y: 0, roll: 0, control: 1 }, // control：操控靈敏度倍率（亂流中變遲鈍）
  kick: { x: 0, y: 0 },                       // 突發的猛烈一推，隨時間衰減
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function updateFov(dt, target) {
  const nextFov = fov + (target - fov) * (1 - Math.exp(-5 * dt));
  const settledFov = Math.abs(target - nextFov) < 0.01 ? target : nextFov;
  if (settledFov === fov) return;
  fov = settledFov;
  world.setFov(fov);
}

function currentLevel() {
  return Math.min(99, 1 + Math.floor(elapsed / 15));
}

function updateHud(speed) {
  const turbo = turboRemaining > 0 ? { remaining: turboRemaining, total: TURBO_DURATION } : null;
  ui.updateHud({
    score: Math.floor(score),
    speed: Math.round(speed * 3.6),
    timeSec: elapsed,
    turbo,
    shield,
    hp,
    maxHp: difficulty.hp,
    level: currentLevel(),
  });
}

// 亂流雜訊音量（0～1）；只在數值改變時才通知音訊模組
let stormLevel = 0;
function applyStorm(level) {
  if (level === stormLevel) return;
  stormLevel = level;
  setStorm(level);
}

// 視線變差（霧、天色）；同樣只在數值改變時更新
let weatherLevel = 0;
function applyWeather(level) {
  if (level === weatherLevel) return;
  weatherLevel = level;
  world.setStorm(level, difficulty.turbulence?.fogFar);
}

function scheduleTurbulence(from) {
  const config = difficulty.turbulence;
  turbulence.nextAt = config ? from + config.minGap + Math.random() * (config.maxGap - config.minGap) : Infinity;
  turbulence.until = 0;
  turbulence.push.x = turbulence.push.y = turbulence.push.roll = 0;
  turbulence.push.control = 1;
  turbulence.kick.x = turbulence.kick.y = 0;
  applyWeather(0);
}

/** 亂流的推擠量：兩組不同頻率的正弦疊加成隨機感，前後 0.6 秒淡入淡出。 */
function updateTurbulence(dt) {
  const config = difficulty.turbulence;
  const push = turbulence.push;
  if (!config) return;
  if (turbulence.until === 0 && elapsed >= turbulence.nextAt) {
    turbulence.startedAt = elapsed;
    turbulence.until = elapsed + config.duration;
    turbulence.phase = Array.from({ length: 4 }, () => Math.random() * Math.PI * 2);
    turbulence.nextKick = elapsed + 0.6;
    ui.showToast('⚠ 亂流來襲！', 1600);
  }
  if (turbulence.until === 0) return;
  if (elapsed >= turbulence.until) {
    scheduleTurbulence(elapsed);
    applyStorm(0);
    return;
  }
  const age = elapsed - turbulence.startedAt;
  const fade = Math.min(1, age / 0.6, (turbulence.until - elapsed) / 0.6);
  const [a, b, c, d] = turbulence.phase;
  push.x = config.strength * fade * (0.65 * Math.sin(elapsed * 2.1 + a) + 0.35 * Math.sin(elapsed * 5.3 + b));
  push.y = config.strength * 0.7 * fade * (0.65 * Math.sin(elapsed * 1.7 + c) + 0.35 * Math.sin(elapsed * 4.7 + d));
  // 突發的猛烈一推：每 0.7～1.6 秒一次，方向隨機，快速衰減
  const kick = turbulence.kick;
  if (elapsed >= turbulence.nextKick) {
    const sign = () => (Math.random() < 0.5 ? -1 : 1);
    kick.x = sign() * (0.7 + Math.random() * 0.5) * config.strength * config.kick * fade;
    kick.y = sign() * (0.3 + Math.random() * 0.4) * config.strength * config.kick * fade;
    turbulence.nextKick = elapsed + 0.7 + Math.random() * 0.9;
    world.shake(0.45 * fade, 0.25);
  }
  const decay = Math.exp(-3 * dt);
  kick.x *= decay;
  kick.y *= decay;
  push.x += kick.x;
  push.y += kick.y;
  push.roll = (push.x / config.strength) * 0.5;
  push.control = 1 - config.sluggish * fade; // 操控變遲鈍
  const level = Math.round(fade * 20) / 20; // 量化以減少呼叫次數
  applyStorm(level);
  applyWeather(level);
  // 鏡頭持續抖動（每 0.25 秒補一次，避免頻繁重設）
  if (Math.floor(elapsed * 4) !== Math.floor((elapsed - 0.05) * 4)) world.shake(0.12 + 0.18 * fade, 0.3);
}

function startGame(key) {
  difficultyKey = key;
  difficulty = DIFFICULTY[key];
  spawner.setConfig(difficulty);
  spawner.reset();
  activeResult = null;
  elapsed = 0;
  score = 0;
  turboRemaining = 0;
  shield = false;
  hp = difficulty.hp;
  invulnerableUntil = 0;
  flashUntil = 0;
  fov = 70;
  gameOverDelay = 0;
  scheduleTurbulence(0);
  plane.position.set(0, 0, 0);
  plane.rotation.set(0, 0, 0);
  plane.visible = true;
  world.setFov(fov);
  world.setShield(shield);
  state = 'play';
  if (input.calibrate?.()) ui.showToast('已用目前姿態校正零點（按 C 可重新校正）');
  input.setEnabled(true);
  ui.showScreen('play');
  updateHud(difficulty.baseSpeed);
}

function fly(dt) {
  const { pitch, yaw, roll } = input.get();
  const vy = clamp(pitch / 45, -1, 1) * 14 * turbulence.push.control;
  const vx = (clamp(yaw / 45, -1, 1) * 16 + clamp(roll / 45, -1, 1) * 4) * turbulence.push.control;
  const gust = turbulence.push;
  plane.position.x = clamp(plane.position.x + (vx + gust.x) * dt, -BOUNDS.x, BOUNDS.x);
  plane.position.y = clamp(plane.position.y + (vy + gust.y) * dt, -BOUNDS.y, BOUNDS.y);

  // 左右輸入控制橫移速度，機頭轉向與側傾只影響模型姿態。
  const turn = vx / 20;
  const follow = 1 - Math.exp(-8 * dt);
  const pitchTarget = pitch * 0.5 * DEG_TO_RAD;
  const headingTarget = -turn * 25 * DEG_TO_RAD;
  const rollTarget = (-roll * 0.8 - turn * 35) * DEG_TO_RAD - gust.roll;
  plane.rotation.x += (pitchTarget - plane.rotation.x) * follow;
  plane.rotation.y += (headingTarget - plane.rotation.y) * follow;
  plane.rotation.z += (rollTarget - plane.rotation.z) * follow;
}

function updatePlay(dt) {
  const boosted = turboRemaining > 0;
  elapsed += dt;
  const speedScale = Math.min(difficulty.maxSpeedScale, 1 + difficulty.rampPerSec * elapsed);
  const speed = difficulty.baseSpeed * speedScale * (boosted ? 1.6 : 1);
  score += 10 * dt * (boosted ? 2 : 1) * difficulty.scoreMultiplier;
  turboRemaining = Math.max(0, turboRemaining - dt);
  updateTurbulence(dt);
  fly(dt);

  const events = spawner.update(dt, speed, elapsed, plane.position, {
    canCollide: elapsed >= invulnerableUntil,
    canSpawnHeart: hp < difficulty.hp,
  });
  for (const event of events) {
    if (event.type === 'pickup') {
      switch (event.kind) {
        case 'coin':
          score += 500 * difficulty.scoreMultiplier;
          break;
        case 'turbo':
          turboRemaining = TURBO_DURATION;
          break;
        case 'shield':
          shield = true;
          world.setShield(true);
          break;
        case 'heart':
          hp = Math.min(difficulty.hp, hp + 1);
          break;
      }
      playSfx(event.kind);
    } else if (elapsed < invulnerableUntil) {
      continue;
    } else if (shield) {
      shield = false;
      invulnerableUntil = elapsed + 0.5;
      spawner.consume(event.handle);
      world.setShield(false);
      playSfx('shieldBreak');
    } else {
      hp--;
      playSfx('crash');
      if (hp > 0) {
        invulnerableUntil = elapsed + 1.5;
        flashUntil = invulnerableUntil;
        world.shake(0.6, 0.3);
        continue;
      }
      state = 'gameover';
      gameOverDelay = 0.6;
      input.setEnabled(false);
      world.shake(1.2, 0.5);
      break;
    }
  }

  const flashRemaining = flashUntil - elapsed;
  plane.visible = flashRemaining <= 0 || Math.floor(flashRemaining * 6) % 2 === 0;
  updateFov(dt, turboRemaining > 0 ? 90 : 70);
  world.update(dt, speed);
  updateHud(speed);
}

function showGameOver() {
  const result = { score: Math.floor(score), timeSec: elapsed, submitted: false };
  activeResult = result;
  ui.showGameOver({ score: result.score, timeSec: result.timeSec, difficulty: difficultyKey, level: currentLevel() });
  ui.showScreen('gameover');
  result.boardReady = loadBoard().then((entries) => {
    if (activeResult === result) ui.renderLeaderboard(entries);
  });
}

function frame(now) {
  const dt = previousFrame === undefined ? 0 : Math.min((now - previousFrame) / 1000, 0.05);
  previousFrame = now;

  if (state === 'menu') {
    menuTime += dt;
    plane.position.y = Math.sin(menuTime * 1.7) * 0.4;
    world.update(dt, DIFFICULTY.normal.baseSpeed);
  } else if (state === 'play') {
    updatePlay(dt);
  } else if (state === 'paused') {
    // 暫停：場景凍結，只繼續繪製
  } else {
    world.update(dt, 0);
    if (gameOverDelay > 0) {
      gameOverDelay = Math.max(0, gameOverDelay - dt);
      if (gameOverDelay === 0) showGameOver();
    }
  }

  if (state !== 'play') {
    applyStorm(0);
    if (state !== 'paused') applyWeather(0);
  } // 暫停、結束或回選單時關掉亂流雜訊
  ui.setWsStatus(input.wsState(), input.wsRaw());
  world.render();
  requestAnimationFrame(frame);
}

ui.onStart(() => {
  if (state !== 'menu') return;
  unlockAudio();
  playSfx('click');
  startGame(ui.getDifficulty());
});

// 回主選單後，玩家可以調整難度再開始下一局。
function backToMenu() {
  spawner.reset();
  activeResult = null;
  gameOverDelay = 0;
  turboRemaining = 0;
  shield = false;
  invulnerableUntil = 0;
  flashUntil = 0;
  fov = 70;
  menuTime = 0;
  scheduleTurbulence(0);
  turbulence.nextAt = Infinity;
  plane.position.set(0, 0, 0);
  plane.rotation.set(0, 0, 0);
  plane.visible = true;
  world.setFov(fov);
  world.setShield(false);
  state = 'menu';
  input.setEnabled(false);
  ui.showScreen('menu');
}

// ---- 暫停：Esc / P / 暫停鈕切換；切到別的分頁會自動暫停 ----
function pauseGame() {
  if (state !== 'play') return;
  state = 'paused';
  input.setEnabled(false);
  ui.showPause(true);
}

function resumeGame() {
  if (state !== 'paused') return;
  state = 'play';
  input.setEnabled(true);
  ui.showPause(false);
}

ui.onPause(() => {
  if (state === 'play') pauseGame();
  else if (state === 'paused') resumeGame();
});
ui.onHide(pauseGame);
ui.onResume(() => {
  playSfx('click');
  resumeGame();
});
ui.onPauseToMenu(() => {
  if (state !== 'paused') return;
  playSfx('click');
  ui.showPause(false);
  backToMenu();
});

ui.onBackToMenu(() => {
  if (state !== 'gameover') return;
  playSfx('click');
  backToMenu();
});

ui.onSave(async (name) => {
  const result = activeResult;
  if (!result || result.submitted) return;
  result.submitted = true;

  // 先載入本局榜單，再儲存並標記名次，避免初次載入蓋掉標記。
  await result.boardReady;
  const { entries, index } = await saveScore(name, result.score, result.timeSec);
  if (activeResult === result) ui.renderLeaderboard(entries, index);
});

ui.onDownload(downloadJson);
input.setEnabled(false);
ui.showScreen('menu');
requestAnimationFrame(frame);
