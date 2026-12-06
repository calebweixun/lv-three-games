import * as THREE from 'three';

const BOUNDS = { x: 14, y: 8 };
const SPAWN_Z = -220;
const PLANE_RADIUS = 1.1;
const BALLOON_SWAY = 0.9;
const MAX_POSITION_RETRIES = 5;
const WAVE_GAP = PLANE_RADIUS * 2 * 2.5 + 1;
const DEFAULT_CONFIG = {
  startInterval: 1.1, minInterval: 0.55, rampSeconds: 110,
  startObstacleRatio: 0.55, maxObstacleRatio: 0.75,
  startMissile: 0.1, maxMissile: 0.3, homingSpeed: 9, salvo: 0,
};
// 追蹤飛彈：離飛機還有這麼多秒就停止轉向（讓玩家有最後的閃避時間）。
const MISSILE_COMMIT_ETA = 0.8;
// 玩家停在原地超過這個時間（秒）就派飛彈追他，防止掛機不死。
const STILL_RADIUS = 2.5;
const STILL_LIMIT = 1.8;
const STILL_RETRIGGER = 1.0;
const BURST_COLORS = {
  coin: [new THREE.Color(0xffcf42)],
  turbo: [new THREE.Color(0x36bbff)],
  shield: [new THREE.Color(0x61f577)],
  heart: [new THREE.Color(0xff64a5), new THREE.Color(0xffb5d2)],
  obstacle: [new THREE.Color(0xa8a6aa), new THREE.Color(0xff8b4a)],
};

const clampTo = (value, limit) => Math.max(-limit, Math.min(limit, value));

function addMesh(group, geometry, material, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  group.add(mesh);
  return mesh;
}

function makeCloud() {
  const model = new THREE.Group();
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  const material = new THREE.MeshLambertMaterial({ color: 0x505366, flatShading: true });
  addMesh(model, geometry, material, -1.25, 0, 0).scale.set(1.25, 1.05, 1.15);
  addMesh(model, geometry, material, 0, 0.3, -0.3).scale.set(1.4, 1.36, 1.27);
  addMesh(model, geometry, material, 1.25, -0.18, 0).scale.set(1.17, 0.92, 1.12);
  addMesh(model, geometry, material, 0.15, -0.25, 0.7).scale.set(1.4, 0.97, 1.08);

  const bolt = new THREE.Shape();
  bolt.moveTo(0.02, -0.66);
  bolt.lineTo(0.56, -0.66);
  bolt.lineTo(0.14, -1.45);
  bolt.lineTo(0.53, -1.45);
  bolt.lineTo(-0.39, -2.52);
  bolt.lineTo(-0.13, -1.66);
  bolt.lineTo(-0.48, -1.66);
  bolt.closePath();
  const lightning = addMesh(model, new THREE.ShapeGeometry(bolt), new THREE.MeshBasicMaterial({
    color: 0xffed95,
    side: THREE.DoubleSide,
  }), 0, 0, 0.95);
  lightning.name = 'lightning';
  lightning.visible = false;
  return model;
}

function makeBalloon() {
  const model = new THREE.Group();
  const coral = new THREE.MeshLambertMaterial({ color: 0xf05254, flatShading: true });
  const cream = new THREE.MeshLambertMaterial({ color: 0xffdc69, flatShading: true });
  const wood = new THREE.MeshLambertMaterial({ color: 0x975439, flatShading: true });
  const panelAngle = Math.PI / 3;
  for (let i = 0; i < 6; i++) {
    const panel = new THREE.SphereGeometry(1.72, 3, 8, i * panelAngle, panelAngle);
    addMesh(model, panel, i % 2 === 0 ? coral : cream, 0, 0.48).scale.y = 1.12;
  }

  const rope = new THREE.CylinderGeometry(0.035, 0.035, 1.0, 4);
  for (const x of [-0.36, 0.36]) {
    for (const z of [-0.36, 0.36]) {
      addMesh(model, rope, wood, x, -1.65, z);
    }
  }
  addMesh(model, new THREE.BoxGeometry(0.98, 0.62, 0.98), wood, 0, -2.27);
  return model;
}

function makeRock() {
  const model = new THREE.Group();
  const geometry = new THREE.DodecahedronGeometry(1.5);
  const material = new THREE.MeshLambertMaterial({ color: 0x8b7469, flatShading: true });
  const rock = addMesh(model, geometry, material);
  rock.scale.set(1.26, 0.83, 1.05);
  rock.rotation.set(0.35, 0.45, -0.2);
  return model;
}

function makeBirds() {
  const bird = new THREE.Group();
  const plumage = new THREE.MeshLambertMaterial({ color: 0xfcf0d7, flatShading: true });
  const wingMaterial = new THREE.MeshLambertMaterial({ color: 0xa25b4a, side: THREE.DoubleSide });
  const beakMaterial = new THREE.MeshLambertMaterial({ color: 0xffad36 });
  addMesh(bird, new THREE.IcosahedronGeometry(0.32), plumage).scale.z = 1.5;
  addMesh(bird, new THREE.ConeGeometry(0.1, 0.28, 4), beakMaterial, 0, 0, 0.49).rotation.x = Math.PI / 2;

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.19);
  wingShape.lineTo(0.8, -0.06);
  wingShape.lineTo(0.55, -0.36);
  wingShape.lineTo(0, -0.22);
  wingShape.closePath();
  const wingGeometry = new THREE.ShapeGeometry(wingShape);
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.name = side < 0 ? 'leftWing' : 'rightWing';
    pivot.position.x = side * 0.16;
    const wing = addMesh(pivot, wingGeometry, wingMaterial);
    wing.rotation.x = Math.PI / 2;
    wing.scale.x = side;
    bird.add(pivot);
  }

  const flock = new THREE.Group();
  bird.position.set(0, 0.26, 0.62);
  flock.add(bird);
  for (const x of [-1.13, 1.13]) {
    const follower = bird.clone();
    follower.position.set(x, -0.18, -0.44);
    flock.add(follower);
  }
  return flock;
}

function makeMissile() {
  // 機頭朝 +Z（飛向玩家）的卡通飛彈：紅色彈身、白色環帶、深色彈頭、黃色尾翼與噴火。
  const model = new THREE.Group();
  const red = new THREE.MeshLambertMaterial({ color: 0xf05254, flatShading: true });
  const white = new THREE.MeshLambertMaterial({ color: 0xfff6e0, flatShading: true });
  const dark = new THREE.MeshLambertMaterial({ color: 0x3a3f5c, flatShading: true });
  const yellow = new THREE.MeshLambertMaterial({ color: 0xffdc69, flatShading: true });
  const body = addMesh(model, new THREE.CylinderGeometry(0.5, 0.5, 2.4, 8), red);
  body.rotation.x = Math.PI / 2;
  const band = addMesh(model, new THREE.CylinderGeometry(0.53, 0.53, 0.35, 8), white, 0, 0, 0.35);
  band.rotation.x = Math.PI / 2;
  const nose = addMesh(model, new THREE.ConeGeometry(0.5, 0.95, 8), dark, 0, 0, 1.65);
  nose.rotation.x = Math.PI / 2;
  const fin = new THREE.BoxGeometry(0.08, 1.5, 0.75);
  addMesh(model, fin, yellow, 0, 0, -1.0);
  addMesh(model, fin, yellow, 0, 0, -1.0).rotation.z = Math.PI / 2;
  const flame = addMesh(model, new THREE.ConeGeometry(0.34, 1.0, 6), new THREE.MeshBasicMaterial({ color: 0xff9b2f }), 0, 0, -1.85);
  flame.rotation.x = -Math.PI / 2;
  flame.name = 'flame';
  model.scale.set(1.4, 1.4, 1.4); // 視覺上比碰撞範圍大一點，遠處也看得見
  return model;
}

function makeCoin() {
  const model = new THREE.Group();
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const angle = Math.PI / 2 + i * Math.PI / 5;
    const radius = i % 2 === 0 ? 1.13 : 0.53;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (i === 0) star.moveTo(x, y);
    else star.lineTo(x, y);
  }
  star.closePath();

  const geometry = new THREE.ExtrudeGeometry(star, { depth: 0.2, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 1 });
  geometry.translate(0, 0, -0.1);
  addMesh(model, geometry, new THREE.MeshLambertMaterial({
    color: 0xffca3d,
    emissive: 0x9e5100,
    flatShading: true,
  }));
  return model;
}

function makeTurbo() {
  const model = new THREE.Group();
  addMesh(model, new THREE.TorusGeometry(1.75, 0.18, 8, 24), new THREE.MeshLambertMaterial({
    color: 0x4bd7ff,
    emissive: 0x0879bd,
    flatShading: true,
  }));
  return model;
}

function makeShield() {
  const model = new THREE.Group();
  addMesh(model, new THREE.SphereGeometry(1.18, 12, 8), new THREE.MeshPhongMaterial({
    color: 0x54e884,
    emissive: 0x167a38,
    specular: 0xc0ffd0,
    shininess: 50,
    opacity: 0.62,
    transparent: true,
    depthWrite: false,
    flatShading: true,
  }));
  return model;
}

function makeHeart() {
  const model = new THREE.Group();
  const material = new THREE.MeshLambertMaterial({ color: 0xff5798, emissive: 0x8d1545, flatShading: true });
  const lobe = new THREE.SphereGeometry(0.63, 10, 6);
  for (const x of [-0.46, 0.46]) addMesh(model, lobe, material, x, 0.35).scale.z = 0.72;
  const point = addMesh(model, new THREE.ConeGeometry(0.99, 1.35, 8), material, 0, -0.38);
  point.rotation.z = Math.PI;
  point.scale.z = 0.48;
  return model;
}

const MODELS = {
  cloud: { build: makeCloud, radius: 2.8, speed: 1 },
  balloon: { build: makeBalloon, radius: 2.7, speed: 0.6 },
  rock: { build: makeRock, radius: 1.9, speed: 1.5 },
  bird: { build: makeBirds, radius: 2.2, speed: 1.5 },
  missile: { build: makeMissile, radius: 1.15, speed: 1.7 },
  coin: { build: makeCoin, radius: 1.2, speed: 1 },
  turbo: { build: makeTurbo, radius: 1.95, speed: 1 },
  shield: { build: makeShield, radius: 1.18, speed: 1 },
  heart: { build: makeHeart, radius: 1.2, speed: 1 },
};

function animate(object) {
  const { kind, model, age, originX, phase } = object;
  switch (kind) {
    case 'cloud': {
      const flash = (age + phase) % 2.8;
      model.getObjectByName('lightning').visible = flash < 0.1 || (flash > 0.16 && flash < 0.23);
      break;
    }
    case 'balloon':
      model.position.x = THREE.MathUtils.clamp(originX + Math.sin(age * 1.8) * BALLOON_SWAY, -BOUNDS.x, BOUNDS.x);
      model.rotation.z = Math.sin(age * 1.8) * 0.09;
      break;
    case 'rock':
      model.rotation.set(age * 0.6, age * 1.1, 0);
      break;
    case 'bird':
      for (let i = 0; i < model.children.length; i++) {
        const bird = model.children[i];
        const flap = Math.sin(age * 12 + phase + i * 0.7) * 0.8;
        bird.getObjectByName('leftWing').rotation.z = -flap;
        bird.getObjectByName('rightWing').rotation.z = flap;
      }
      break;
    case 'missile':
      model.getObjectByName('flame').scale.set(1, 1, 0.7 + 0.5 * Math.abs(Math.sin(age * 40)));
      break;
    case 'coin':
      model.rotation.y = age * 3.4;
      break;
    case 'heart':
      model.rotation.y = Math.sin(age * 2.6) * 0.55;
      break;
    case 'turbo':
      model.rotation.y = Math.sin(age * 2.1) * 0.16;
      break;
  }
}

function createParticlePool(scene) {
  const capacity = 96;
  const particles = Array.from({ length: capacity }, () => ({
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    color: null,
    life: 0,
  }));
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const colors = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', colors);
  geometry.setDrawRange(0, 0);
  const material = new THREE.PointsMaterial({ size: 0.24, vertexColors: true, depthWrite: false });
  const points = new THREE.Points(geometry, material);
  // 粒子座標直接寫入世界位置，因此略過依賴靜態包圍球的視錐裁切。
  points.frustumCulled = false;
  scene.add(points);

  let activeCount = 0;
  return {
    burst(position, palette) {
      for (let i = 0; i < 14 && activeCount < capacity; i++) {
        const particle = particles[activeCount++];
        particle.position.copy(position);
        particle.velocity.set(Math.random() - 0.5, Math.random() - 0.35, Math.random() - 0.35);
        particle.velocity.multiplyScalar(9 + Math.random() * 9);
        particle.color = palette[i % palette.length];
        particle.life = 0.25 + Math.random() * 0.35;
      }
    },
    update(dt) {
      if (!activeCount) return;

      let i = 0;
      while (i < activeCount) {
        const particle = particles[i];
        particle.life -= dt;
        if (particle.life <= 0) {
          // 把最後一顆存活粒子移到空位，讓可繪製的範圍維持連續。
          particles[i] = particles[--activeCount];
          particles[activeCount] = particle;
          continue;
        }
        particle.velocity.y -= dt * 9;
        particle.position.addScaledVector(particle.velocity, dt);
        const { x, y, z } = particle.position;
        const { r, g, b } = particle.color;
        positions.setXYZ(i, x, y, z);
        colors.setXYZ(i, r, g, b);
        i++;
      }
      geometry.setDrawRange(0, activeCount);
      positions.needsUpdate = true;
      colors.needsUpdate = true;
    },
    dispose() {
      scene.remove(points);
      geometry.dispose();
      material.dispose();
    },
  };
}

export function createSpawner(scene) {
  const active = new Set();
  const prototypes = new Map();
  const lastPlanePosition = new THREE.Vector3();
  const relativeStart = new THREE.Vector3();
  const relativeStep = new THREE.Vector3();
  let hasLastPlanePosition = false;
  let particles;
  let config = DEFAULT_CONFIG;
  let untilSpawn = config.startInterval;
  const stillAnchor = new THREE.Vector3();
  let hasStillAnchor = false;
  let stillTime = 0;

  function overlapsOtherKind(x, y, kind, pickup, speed) {
    const { radius, speed: speedScale } = MODELS[kind];
    const arrival = -SPAWN_Z / (speed * speedScale);
    const arrivalRadius = (radius + PLANE_RADIUS) / (speed * speedScale);
    for (const other of active) {
      if (other.pickup === pickup) continue;
      const otherSpeed = speed * other.speedScale;
      const position = other.model.position;
      const otherArrival = -position.z / otherSpeed;
      const otherArrivalRadius = (other.radius + PLANE_RADIUS) / otherSpeed;
      if (Math.abs(arrival - otherArrival) > arrivalRadius + otherArrivalRadius) continue;

      // 熱氣球的擺幅與飛機半徑都算入接取空間，讓道具有安全的進場路徑。
      const sway = kind === 'balloon' || other.kind === 'balloon' ? BALLOON_SWAY : 0;
      const dx = Math.max(0, Math.abs(other.originX - x) - sway);
      const dy = position.y - y;
      if (dx * dx + dy * dy < (radius + other.radius + 2 * PLANE_RADIUS) ** 2) return true;
    }
    return false;
  }

  function addObject(kind, pickup, x, y, zOffset = 0) {
    const { build, radius, speed: speedScale } = MODELS[kind];
    if (!prototypes.has(kind)) prototypes.set(kind, build());
    const model = prototypes.get(kind).clone();
    model.position.set(x, y, SPAWN_Z + zOffset);
    active.add({ kind, pickup, model, radius, speedScale, originX: x, age: 0, phase: Math.random() * 2.8, hit: false, vx: 0, vy: 0 });
    scene.add(model);
  }

  function spawnWave(kind, speed) {
    const count = Math.random() < 0.5 ? 2 : 3;
    const first = Math.floor(Math.random() * 4);
    const sway = kind === 'balloon' ? BALLOON_SWAY : 0;
    // 內側欄位離航道邊緣至少一個碰撞半徑，熱氣球擺到最內側時也不會占用航道。
    const inner = WAVE_GAP / 2 + MODELS[kind].radius + PLANE_RADIUS + sway;
    const columns = [-BOUNDS.x, -inner, inner, BOUNDS.x];
    const xs = Array.from({ length: count }, (_, index) => columns[(first + index) % columns.length]);
    for (let attempt = 0; attempt <= MAX_POSITION_RETRIES; attempt++) {
      const y = (Math.random() * 2 - 1) * BOUNDS.y;
      if (xs.some(x => overlapsOtherKind(x, y, kind, false, speed))) continue;
      for (const x of xs) addObject(kind, false, x, y);
      return true;
    }
    return false;
  }

  // 追蹤飛彈：從遠方出現，邊飛邊朝飛機目前的位置轉向，快到時才鎖定方向。
  function spawnMissile(nearX, nearY, zOffset = 0) {
    const x = clampTo(nearX ?? (Math.random() * 2 - 1) * BOUNDS.x, BOUNDS.x);
    const y = clampTo(nearY ?? (Math.random() * 2 - 1) * BOUNDS.y, BOUNDS.y);
    addObject('missile', false, x, y, zOffset);
  }

  function steerMissile(object, planePos, dt, speed) {
    const { model } = object;
    const forward = speed * object.speedScale;
    if (-model.position.z / forward > MISSILE_COMMIT_ETA) {
      const follow = 1 - Math.exp(-4 * dt);
      const limit = config.homingSpeed;
      const targetVx = THREE.MathUtils.clamp((planePos.x - model.position.x) * 1.5, -limit, limit);
      const targetVy = THREE.MathUtils.clamp((planePos.y - model.position.y) * 1.5, -limit, limit);
      object.vx += (targetVx - object.vx) * follow;
      object.vy += (targetVy - object.vy) * follow;
    }
    model.position.x = clampTo(model.position.x + object.vx * dt, BOUNDS.x);
    model.position.y = clampTo(model.position.y + object.vy * dt, BOUNDS.y);
    // 機頭朝向移動方向
    model.rotation.y = Math.atan2(object.vx, forward);
    model.rotation.x = -Math.atan2(object.vy, forward);
  }

  function spawn(speed, progress, obstacleRatio, canSpawnHeart) {
    const pickup = Math.random() >= obstacleRatio;
    if (!pickup && Math.random() < THREE.MathUtils.lerp(config.startMissile, config.maxMissile, progress)) {
      spawnMissile();
      // 連射：多一顆稍後到達的飛彈，逼玩家連續閃避
      if (Math.random() < config.salvo) spawnMissile(undefined, undefined, -18);
      return;
    }
    let roll = Math.random();
    let kind;
    if (pickup) {
      if (canSpawnHeart && roll < 0.1) {
        kind = 'heart';
      } else {
        if (canSpawnHeart) roll = (roll - 0.1) / 0.9;
        kind = roll < 0.7 ? 'coin' : roll < 0.85 ? 'turbo' : 'shield';
      }
    } else {
      // 難度成長時，烏雲與高速障礙各自取代一部分慢速熱氣球。
      const cloudRatio = 0.2 + progress * 0.12;
      const fastRatio = 0.25 + progress * 0.29;
      if (roll < cloudRatio) kind = 'cloud';
      else if (roll < cloudRatio + fastRatio / 2) kind = 'rock';
      else if (roll < cloudRatio + fastRatio) kind = 'bird';
      else kind = 'balloon';
      if (Math.random() < progress * 0.24 && spawnWave(kind, speed)) return;
    }

    for (let attempt = 0; attempt <= MAX_POSITION_RETRIES; attempt++) {
      const x = (Math.random() * 2 - 1) * BOUNDS.x;
      const y = (Math.random() * 2 - 1) * BOUNDS.y;
      if (overlapsOtherKind(x, y, kind, pickup, speed)) continue;
      addObject(kind, pickup, x, y);
      return;
    }
  }

  function remove(object) {
    active.delete(object);
    scene.remove(object.model);
  }

  function burst(position, color) {
    particles ??= createParticlePool(scene);
    particles.burst(position, BURST_COLORS[color]);
  }

  function update(dt, speed, elapsed, planePos, { canCollide = true, canSpawnHeart = false } = {}) {
    const events = [];
    const previousPlanePos = hasLastPlanePosition ? lastPlanePosition : planePos;
    for (const object of active) {
      const { model, radius, kind } = object;
      const { x, y, z } = model.position;
      object.age += dt;
      model.position.z += speed * object.speedScale * dt;
      if (kind === 'missile') steerMissile(object, planePos, dt, speed);
      if (model.position.z > 20) {
        remove(object);
        continue;
      }
      animate(object);

      if (object.hit || (!object.pickup && !canCollide) || z > 6 || model.position.z < -6) continue;
      // 高速物件一幀可能越過整架飛機，改測相對移動線段上最靠近飛機的點。
      relativeStart.set(x, y, z).sub(previousPlanePos);
      relativeStep.subVectors(model.position, planePos).sub(relativeStart);
      const closest = THREE.MathUtils.clamp(-relativeStart.dot(relativeStep) / (relativeStep.lengthSq() || 1), 0, 1);
      if (relativeStart.addScaledVector(relativeStep, closest).lengthSq() > (radius + PLANE_RADIUS) ** 2) continue;

      if (object.pickup) {
        const position = model.position.clone();
        remove(object);
        burst(position, kind);
        events.push({ type: 'pickup', kind, position });
      } else {
        object.hit = true;
        canCollide = false;
        events.push({ type: 'hit', kind, handle: object });
      }
    }
    lastPlanePosition.copy(planePos);
    hasLastPlanePosition = true;

    // 防掛機：玩家停在原地太久，就從附近派一顆追蹤飛彈。
    if (!hasStillAnchor || planePos.distanceTo(stillAnchor) > STILL_RADIUS) {
      stillAnchor.copy(planePos);
      hasStillAnchor = true;
      stillTime = 0;
    } else if ((stillTime += dt) > STILL_LIMIT && canCollide) {
      stillTime = STILL_LIMIT - STILL_RETRIGGER;
      spawnMissile(planePos.x + (Math.random() * 2 - 1) * 6, planePos.y + (Math.random() * 2 - 1) * 4);
    }

    untilSpawn -= dt;
    if (untilSpawn <= 0) {
      const progress = THREE.MathUtils.clamp(elapsed / config.rampSeconds, 0, 1);
      untilSpawn += THREE.MathUtils.lerp(config.startInterval, config.minInterval, progress);
      const obstacleRatio = THREE.MathUtils.lerp(config.startObstacleRatio, config.maxObstacleRatio, progress);
      spawn(speed, progress, obstacleRatio, canSpawnHeart);
    }
    particles?.update(dt);
    return events;
  }

  function setConfig({ startInterval, minInterval, rampSeconds, startObstacleRatio, maxObstacleRatio, startMissile, maxMissile, homingSpeed, salvo }) {
    config = {
      startInterval, minInterval, rampSeconds, startObstacleRatio, maxObstacleRatio,
      startMissile: startMissile ?? DEFAULT_CONFIG.startMissile,
      maxMissile: maxMissile ?? DEFAULT_CONFIG.maxMissile,
      homingSpeed: homingSpeed ?? DEFAULT_CONFIG.homingSpeed,
      salvo: salvo ?? DEFAULT_CONFIG.salvo,
    };
    untilSpawn = config.startInterval;
  }

  function consume(handle) {
    if (!active.has(handle) || handle.pickup) return;
    burst(handle.model.position, 'obstacle');
    remove(handle);
  }

  function reset() {
    for (const object of active) remove(object);
    // 模型複本共用原型的幾何和材質，整局結束後各釋放一次。
    const resources = new Set();
    for (const prototype of prototypes.values()) {
      prototype.traverse(child => {
        if (child.geometry) resources.add(child.geometry);
        if (child.material) resources.add(child.material);
      });
    }
    for (const resource of resources) resource.dispose();
    prototypes.clear();
    particles?.dispose();
    particles = undefined;
    untilSpawn = config.startInterval;
    hasLastPlanePosition = false;
    hasStillAnchor = false;
    stillTime = 0;
  }

  return { update, consume, reset, setConfig };
}
