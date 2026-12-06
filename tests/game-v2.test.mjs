import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const presets = {
  easy: { hp: 5, baseSpeed: 24, rampPerSec: 0.004, maxSpeedScale: 1.8, startInterval: 1.5, minInterval: 0.8, rampSeconds: 150, startObstacleRatio: 0.45, maxObstacleRatio: 0.6, scoreMultiplier: 0.8, startMissile: 0.2, maxMissile: 0.45, homingSpeed: 7, salvo: 0.1, turbulence: null },
  normal: { hp: 3, baseSpeed: 30, rampPerSec: 0.007, maxSpeedScale: 2.3, startInterval: 1.1, minInterval: 0.55, rampSeconds: 110, startObstacleRatio: 0.55, maxObstacleRatio: 0.75, scoreMultiplier: 1, startMissile: 0.35, maxMissile: 0.65, homingSpeed: 9, salvo: 0.3, turbulence: { minGap: 12, maxGap: 20, duration: 6, strength: 10, sluggish: 0.3, kick: 1.1, fogFar: 150 } },
  hard: { hp: 2, baseSpeed: 38, rampPerSec: 0.011, maxSpeedScale: 2.8, startInterval: 0.85, minInterval: 0.4, rampSeconds: 80, startObstacleRatio: 0.65, maxObstacleRatio: 0.85, scoreMultiplier: 1.5, startMissile: 0.5, maxMissile: 0.8, homingSpeed: 11, salvo: 0.5, turbulence: { minGap: 7, maxGap: 11, duration: 9, strength: 16, sluggish: 0.5, kick: 1.5, fogFar: 105 } },
};

const [mainSource, spawnerSource] = await Promise.all(
  ['main.js', 'spawner.js'].map(file => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')),
);

async function loadModule(source, globals, dependencies) {
  const context = createContext(globals);
  const module = new SourceTextModule(source, { context });
  await module.link(name => {
    const exports = dependencies[name];
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  return module.namespace;
}

function noop() {}

class Vector3 {
  constructor(x = 0, y = 0, z = 0) {
    this.set(x, y, z);
  }
  set(x, y, z) {
    Object.assign(this, { x, y, z });
    return this;
  }
  copy({ x, y, z }) {
    return this.set(x, y, z);
  }
  distanceTo(other) {
    return Math.hypot(this.x - other.x, this.y - other.y, this.z - other.z);
  }
}

async function createGame(key) {
  const game = { shakes: [], sounds: [], consumed: [] };
  const plane = { position: new Vector3(), rotation: new Vector3() };
  let frame;
  let queuedEvents = [];
  let now = 0;
  await loadModule(mainSource, {
    document: { getElementById: noop },
    requestAnimationFrame: callback => { frame = callback; },
  }, {
    './world.js': { createWorld: () => ({
      plane, setFov: noop, setShield: noop, render: noop,
      shake: (...args) => game.shakes.push(args),
      setStorm: noop,
      update: (_, speed) => { game.speed = speed; },
    }) },
    './spawner.js': { createSpawner: () => ({
      setConfig: config => { game.config = config; },
      reset: noop,
      consume: handle => game.consumed.push(handle),
      update: (_, __, ___, ____, options) => {
        game.options = options;
        return queuedEvents.filter(event => event.type !== 'hit' || options.canCollide);
      },
    }) },
    './input.js': { createInput: () => ({
      get: () => ({ pitch: 0, yaw: 0, roll: 0 }),
      setEnabled: noop,
      wsState: noop, wsRaw: noop,
    }) },
    './ui.js': { createUI: () => ({
      getDifficulty: () => key,
      onStart: callback => { game.start = callback; },
      onBackToMenu: noop, onSave: noop, onDownload: noop,
      onPause: noop, onHide: noop, onResume: noop, onPauseToMenu: noop, showPause: noop, showToast: noop,
      showScreen: screen => { game.screen = screen; },
      showGameOver: result => { game.result = result; },
      updateHud: hud => { game.hud = hud; },
      setWsStatus: noop, renderLeaderboard: noop,
    }) },
    './leaderboard.js': { loadBoard: async () => [], saveScore: noop, downloadJson: noop },
    './audio.js': { unlockAudio: noop, playSfx: sound => game.sounds.push(sound), setStorm: noop },
  });
  frame(now);
  game.start();
  assert.equal(game.screen, 'play');
  game.step = (frames = 1, events = []) => {
    queuedEvents = events;
    for (let i = 0; i < frames; i++) frame(now += 50);
    queuedEvents = [];
  };
  return game;
}

test('撞擊扣血並短暫無敵，護盾先抵擋，愛心回血不超過上限', async () => {
  const game = await createGame('normal');
  const hit = { type: 'hit', handle: {} };
  const shield = { type: 'pickup', kind: 'shield' };
  const heart = { type: 'pickup', kind: 'heart' };

  assert.equal(game.hud.hp, 3);
  game.step(1, [hit]);
  assert.equal(game.hud.hp, 2);
  assert.deepEqual(game.shakes.at(-1), [0.6, 0.3]);
  assert.equal(game.sounds.at(-1), 'crash');
  game.step(1, [hit, shield]);
  assert.equal(game.hud.hp, 2);
  assert.equal(game.hud.shield, true);
  assert.equal(game.options.canSpawnHeart, true);
  game.step(28, [hit]);
  assert.equal(game.hud.hp, 2);
  assert.equal(game.options.canCollide, false);

  game.step();
  game.step(1, [hit]);
  assert.equal(game.hud.hp, 2);
  assert.equal(game.hud.shield, false);
  assert.deepEqual(game.consumed, [hit.handle]);
  game.step(9, [hit]);
  assert.equal(game.hud.hp, 2);
  assert.equal(game.options.canCollide, false);
  game.step();
  game.step(1, [hit]);
  assert.equal(game.hud.hp, 1);
  game.step(3, [heart]);
  assert.equal(game.hud.hp, 3);
  assert.equal(game.options.canSpawnHeart, false);

  game.step(31, [hit]);
  assert.equal(game.hud.hp, 2);
  game.step(31, [hit]);
  assert.equal(game.hud.hp, 1);
  game.step(31, [hit]);
  assert.equal(game.hud.hp, 0);
  assert.equal(game.screen, 'play');
  assert.deepEqual(game.shakes.at(-1), [1.2, 0.5]);
  game.step(12);
  assert.equal(game.screen, 'gameover');
});

// 測試以輕量場景物件替代 WebGL 模型，保留實際的生成與重置流程。
class Geometry {
  moveTo() {}
  lineTo() {}
  closePath() {}
  translate() {}
  dispose() {}
}

class Material {
  constructor({ color }) { this.color = color; }
  dispose() {}
}

class Group {
  position = new Vector3();
  rotation = new Vector3();
  scale = new Vector3();
  children = [];
  add(child) { this.children.push(child); }
  remove(child) { this.children.splice(this.children.indexOf(child), 1); }
  clone() {
    const copy = Object.assign(new this.constructor(), this);
    copy.position = new Vector3().copy(this.position);
    copy.rotation = new Vector3().copy(this.rotation);
    copy.children = this.children.map(child => child.clone());
    return copy;
  }
  getObjectByName(name) { return this.children.find(child => child.name === name); }
  traverse(visit) {
    visit(this);
    for (const child of this.children) child.traverse(visit);
  }
}

class Mesh extends Group {
  constructor(geometry, material) {
    super();
    Object.assign(this, { geometry, material });
  }
}

const random = [];
const { createSpawner } = await loadModule(spawnerSource, {
  Math: Object.assign(Object.create(Math), { random: () => random.shift() ?? 0.5 }),
}, { three: {
  Vector3, Group, Mesh, Color: class {}, Shape: Geometry,
  MeshLambertMaterial: Material, MeshBasicMaterial: Material,
  BoxGeometry: Geometry, ConeGeometry: Geometry, CylinderGeometry: Geometry, DodecahedronGeometry: Geometry,
  ExtrudeGeometry: Geometry, IcosahedronGeometry: Geometry, ShapeGeometry: Geometry, SphereGeometry: Geometry,
  MathUtils: { clamp: (x, min, max) => Math.max(min, Math.min(max, x)), lerp: (a, b, t) => a + (b - a) * t },
} });

const planePos = new Vector3(0, 0, 0);
const epsilon = 0.000001;

test('三種難度的速度、生成間隔與障礙物比例達到各自的曲線及上限', async () => {
  for (const [key, expected] of Object.entries(presets)) {
    const game = await createGame(key);
    assert.equal(JSON.stringify(game.config), JSON.stringify(expected));
    assert.equal(game.hud.maxHp, expected.hp);
    assert.equal(game.hud.speed, Math.round(expected.baseSpeed * 3.6));
    game.step(800);
    assert.ok(Math.abs(game.speed - expected.baseSpeed * (1 + expected.rampPerSec * 40)) < epsilon);
    game.step(4000);
    assert.equal(game.speed, expected.baseSpeed * expected.maxSpeedScale);
    game.step(1, [{ type: 'pickup', kind: 'turbo' }]);
    game.step();
    assert.equal(game.speed, expected.baseSpeed * expected.maxSpeedScale * 1.6);

    const scene = new Group();
    const spawner = createSpawner(scene);
    spawner.setConfig(game.config);
    for (const [elapsed, progress] of [[0, 0], [expected.rampSeconds / 2, 0.5], [expected.rampSeconds * 2, 1]]) {
      const interval = expected.startInterval + (expected.minInterval - expected.startInterval) * progress;
      const ratio = expected.startObstacleRatio + (expected.maxObstacleRatio - expected.startObstacleRatio) * progress;
      spawner.reset();
      random.splice(0, random.length, ratio - epsilon, 0.99, 0.1);
      spawner.update(expected.startInterval - epsilon, 1, elapsed, planePos);
      assert.equal(scene.children.length, 0);
      spawner.update(epsilon * 2, 1, elapsed, planePos);
      assert.equal(scene.children[0].children[0].material.color, 0x505366);

      // 分開烏雲與道具的路徑，才能單獨觀察生成比例與間隔。
      random.splice(0, random.length, ratio + epsilon, 0.1, 0.95, 0.95);
      spawner.update(interval - epsilon * 3, 1, elapsed, planePos);
      assert.equal(scene.children.length, 1);
      spawner.update(epsilon * 3, 1, elapsed, planePos);
      assert.equal(scene.children[1].children[0].material.color, 0xffca3d);
    }
  }
});

test('所有組合波欄位與障礙種類都留有寬於飛機直徑 2.5 倍的航道', () => {
  const scene = new Group();
  const spawner = createSpawner(scene);
  for (const [kindRoll, radiusWithSway] of [[0.1, 2.8], [0.4, 1.9], [0.7, 2.2], [0.9, 2.7 + 0.9]]) {
    for (const count of [2, 3]) {
      for (let first = 0; first < 4; first++) {
        spawner.reset();
        random.splice(0, random.length, 0, 0.99, kindRoll, 0, count === 2 ? 0 : 0.9, (first + 0.5) / 4);
        spawner.update(1.1, 30, 110, planePos);
        const centers = scene.children.map(model => model.position.x).sort((a, b) => a - b);
        assert.equal(centers.length, count);
        assert.equal(new Set(centers).size, count);

        const clearance = radiusWithSway + 1.1;
        let right = -14;
        let gap = 0;
        for (const center of centers) {
          gap = Math.max(gap, center - clearance - right);
          right = Math.max(right, center + clearance);
        }
        assert.ok(Math.max(gap, 14 - right) > 2 * 1.1 * 2.5);
      }
    }
  }
});

const isMissile = model => Boolean(model.getObjectByName('flame'));

test('玩家停在原地超過 1.8 秒，就會從附近派出追蹤飛彈', () => {
  const scene = new Group();
  const spawner = createSpawner(scene);
  spawner.setConfig({ ...presets.normal, startInterval: 1000, minInterval: 1000 });
  const still = new Vector3(5, 2, 0);
  spawner.update(0.01, 30, 0, still); // 先記下停留起點
  spawner.update(1.7, 30, 0, still);
  assert.equal(scene.children.length, 0, '1.7 秒內不派');
  spawner.update(0.2, 30, 0, still);
  assert.equal(scene.children.filter(isMissile).length, 1);
  const missile = scene.children.find(isMissile);
  assert.ok(Math.abs(missile.position.x - 5) <= 6.1 && Math.abs(missile.position.y - 2) <= 4.1, '出現在玩家附近');

  // 持續移動的玩家不會觸發
  const movingScene = new Group();
  const mover = createSpawner(movingScene);
  mover.setConfig({ ...presets.normal, startInterval: 1000, minInterval: 1000 });
  for (let i = 0; i < 40; i++) mover.update(0.1, 30, 0, new Vector3(i * 3, 0, 0));
  assert.equal(movingScene.children.length, 0);
});

test('追蹤飛彈會朝飛機位置轉向，接近時鎖定方向', () => {
  const scene = new Group();
  const spawner = createSpawner(scene);
  spawner.setConfig({ ...presets.normal, startInterval: 1000, minInterval: 1000, startMissile: 1, maxMissile: 1 });
  // 讓下一次生成必為障礙物並走飛彈路徑，位置在 x=-10、y=0
  spawner.update(1000, 30, 0, new Vector3(-10, 0, 0));
  scene.children.length = 0;
  random.splice(0, random.length, 0, 0, 0.5, 0.5);
  spawner.update(0.0001, 30, 0, new Vector3(-10, 0, 0));
  spawner.update(1000, 30, 0, new Vector3(-10, 0, 0));
  const missile = scene.children.find(isMissile);
  assert.ok(missile, '應有飛彈');
  const plane = new Vector3(10, 0, 0);
  const startX = missile.position.x;
  for (let i = 0; i < 20; i++) spawner.update(0.05, 30, 0, plane);
  assert.ok(missile.position.x > startX, '朝飛機（右方）移動');
  // 鎖定後（ETA < 0.8 秒）移動方向不再改變
  while (-missile.position.z / (30 * 1.7) > 0.8) spawner.update(0.05, 30, 0, plane);
  const locked = missile.position.x;
  plane.x = -10;
  for (let i = 0; i < 4; i++) spawner.update(0.05, 30, 0, plane);
  assert.ok(missile.position.x >= locked - 1e-9, '鎖定後不會因飛機改向而折返');
});
