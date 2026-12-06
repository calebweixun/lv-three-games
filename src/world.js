import * as THREE from 'three';

const SCROLL_DEPTH = 300;
const RECYCLE_Z = 65;
const HORIZON_COLOR = 0xc3ebff;

function matte(color) {
  return new THREE.MeshLambertMaterial({ color, flatShading: true });
}

function addMesh(parent, geometry, material, x, y, z) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function createSky(scene) {
  const geometry = new THREE.SphereGeometry(360, 32, 24);
  const positions = geometry.getAttribute('position');
  const colors = new Float32Array(positions.count * 3);
  const horizon = new THREE.Color(HORIZON_COLOR);
  const zenith = new THREE.Color(0x3289e8);
  const nadir = new THREE.Color(0x8dd9ef);
  const color = new THREE.Color();

  // 以球面高度決定頂點顏色，大片淡藍集中在地平線附近。
  for (let i = 0; i < positions.count; i++) {
    const height = positions.getY(i) / 360;
    const endColor = height < 0 ? nadir : zenith;
    const blend = THREE.MathUtils.smoothstep(Math.abs(height), 0, 0.68);
    color.copy(horizon).lerp(endColor, blend).toArray(colors, i * 3);
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
  const sky = addMesh(scene, geometry, material, 0, 0, 0);
  sky.renderOrder = -1;
  return sky;
}

function createPlane(scene) {
  const plane = new THREE.Group();
  const red = matte(0xf23b38);
  const cream = matte(0xfff3db);
  const glass = matte(0x24547c);
  const propellerPaint = matte(0x232d43);
  const gold = matte(0xffc24f);
  const round = new THREE.SphereGeometry(1, 14, 8);
  const box = new THREE.BoxGeometry();

  const fuselage = new THREE.CapsuleGeometry(0.67, 1.68, 5, 14);
  fuselage.rotateX(Math.PI / 2);
  addMesh(plane, fuselage, red, 0, 0, 0);
  const cowling = addMesh(plane, round, cream, 0, 0, -1.18);
  cowling.scale.set(0.73, 0.73, 0.48);
  const canopy = addMesh(plane, round, glass, 0, 0.56, -0.13);
  canopy.scale.set(0.43, 0.49, 0.63);

  // 翼型在 XY 平面上繪製，再轉到 XZ 平面，較窄的翼尖略往機尾掃掠。
  const outline = new THREE.Shape();
  outline.moveTo(-2.34, -0.12);
  outline.lineTo(-0.65, -0.62);
  outline.lineTo(0.65, -0.62);
  outline.lineTo(2.34, -0.12);
  outline.lineTo(2.28, 0.46);
  outline.lineTo(0.71, 0.69);
  outline.lineTo(-0.71, 0.69);
  outline.lineTo(-2.28, 0.46);
  outline.closePath();
  const wing = new THREE.ExtrudeGeometry(outline, { depth: 0.16, bevelEnabled: false });
  wing.rotateX(Math.PI / 2);
  addMesh(plane, wing, cream, 0, 0.02, 0);

  for (const side of [-1, 1]) {
    const stripe = addMesh(plane, box, red, side * 1.95, 0.027, 0.19);
    stripe.scale.set(0.28, 0.045, 0.52);
  }

  const tailplane = addMesh(plane, box, cream, 0, 0.06, 1.15);
  tailplane.scale.set(2.08, 0.12, 0.48);
  const fin = addMesh(plane, box, red, 0, 0.46, 1.04);
  fin.scale.set(0.15, 0.92, 0.54);
  fin.rotation.x = 0.34;

  // 將槳葉與槳帽掛在同一個群組，繞機身前後軸一起轉動。
  const propeller = new THREE.Group();
  propeller.position.z = -1.68;
  plane.add(propeller);
  const blade = addMesh(propeller, box, propellerPaint, 0, 0, 0);
  blade.scale.set(0.16, 1.7, 0.085);
  for (const side of [-1, 1]) {
    const tip = addMesh(propeller, box, gold, 0, side * 0.72, 0);
    tip.scale.set(0.17, 0.2, 0.095);
  }
  const spinner = addMesh(propeller, round, red, 0, 0, -0.055);
  spinner.scale.set(0.22, 0.22, 0.16);

  const shield = addMesh(
    plane,
    new THREE.IcosahedronGeometry(2.65, 2),
    new THREE.MeshLambertMaterial({
      color: 0x59f69a,
      emissive: 0x146934,
      flatShading: true,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    }),
    0, 0, 0,
  );
  shield.visible = false;
  scene.add(plane);
  return { plane, propeller, shield };
}

function createScenery(scene) {
  const scenery = [];
  const cloudBox = new THREE.BoxGeometry();
  const white = matte(0xffffff);
  const cloudShade = matte(0xe5f2ff);
  const grassGeometry = new THREE.CylinderGeometry(0.86, 1, 0.38, 7);
  const rockGeometry = new THREE.CylinderGeometry(1, 0.28, 1.5, 7);
  const grass = matte(0x78c85e);
  const rock = matte(0x9c8173);
  const random = THREE.MathUtils.randFloat;

  for (let i = 0; i < 36; i++) {
    const cloud = new THREE.Group();
    const near = i < 14;
    const side = i % 2 === 0 ? -1 : 1;
    cloud.position.set(
      side * (near ? random(22, 39) : random(35, 96)),
      near ? random(4, 20) : random(0, 38),
      -i * SCROLL_DEPTH / 36,
    );
    cloud.scale.setScalar(near ? random(0.7, 1.2) : random(1.2, 2.35));
    cloud.rotation.y = random(-0.55, 0.55);
    addMesh(cloud, cloudBox, cloudShade, 0, 0, 0).scale.set(7.5, 1.4, 3.3);
    addMesh(cloud, cloudBox, white, -1.22, 0.96, 0.1).scale.set(3.5, 2.2, 3);
    addMesh(cloud, cloudBox, white, 1.48, 0.45, -0.28).scale.set(3.85, 1.7, 3.15);
    scene.add(cloud);
    scenery.push(cloud);
  }

  for (let i = 0; i < 18; i++) {
    const island = new THREE.Group();
    const size = random(5, 11);
    island.position.set(random(-52, 52), random(-18, -14), -i * SCROLL_DEPTH / 18);
    island.rotation.y = random(0, Math.PI * 2);
    island.scale.set(size, random(2, 4), size * random(0.75, 1.3));
    addMesh(island, grassGeometry, grass, 0, 0, 0);
    addMesh(island, rockGeometry, rock, 0, -0.94, 0);
    scene.add(island);
    scenery.push(island);
  }

  return scenery;
}

export function createWorld(canvas) {
  const scene = new THREE.Scene();
  const FOG_NEAR = 55;
  const FOG_FAR = 285;
  scene.fog = new THREE.Fog(HORIZON_COLOR, FOG_NEAR, FOG_FAR);
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 500);
  // 手機（粗略指標）關閉抗鋸齒以省 GPU；解析度倍率上限在 resize() 內限制為 2
  const isMobile = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isMobile });
  const hemisphere = new THREE.HemisphereLight(0xe5f6ff, 0xc5a995, 1.55);
  scene.add(hemisphere);
  const sun = new THREE.DirectionalLight(0xfff3d9, 2);
  sun.position.set(-12, 20, 8);
  scene.add(sun);

  const sky = createSky(scene);
  const scenery = createScenery(scene);
  const { plane, propeller, shield } = createPlane(scene);
  const cameraOffset = new THREE.Vector3(0, 2.2, 9);
  const lookOffset = new THREE.Vector3(0, 0, -6);
  const chasePosition = cameraOffset.clone();
  const desiredPosition = new THREE.Vector3();
  const desiredTarget = new THREE.Vector3();
  const aimMatrix = new THREE.Matrix4();
  const aimAngles = new THREE.Euler(0, 0, 0, 'YXZ');
  const aimRotation = new THREE.Quaternion();
  const rollLimit = THREE.MathUtils.degToRad(35);
  let shakeIntensity = 0;
  let shakeDuration = 0;
  let shakeRemaining = 0;

  camera.position.copy(chasePosition);
  sky.position.copy(camera.position);

  function update(dt, speed) {
    propeller.rotation.z = (propeller.rotation.z + (15 + speed * 0.35) * dt) % (Math.PI * 2);
    const distance = speed * dt;

    // 重用同一批地景，越過鏡頭後移回循環帶的另一端。
    for (const object of scenery) {
      object.position.z += distance;
      if (object.position.z > RECYCLE_Z) object.position.z -= SCROLL_DEPTH;
    }

    desiredPosition.copy(cameraOffset).applyQuaternion(plane.quaternion).add(plane.position);
    desiredTarget.copy(lookOffset).applyQuaternion(plane.quaternion).add(plane.position);
    chasePosition.lerp(desiredPosition, 1 - Math.exp(-8 * dt));
    camera.position.copy(chasePosition);

    // 從平滑後的位置取景，保留機頭前方的視野；以水平姿態的俯視角為基準抑制仰俯擺動。
    aimMatrix.lookAt(chasePosition, desiredTarget, camera.up);
    aimAngles.setFromRotationMatrix(aimMatrix);
    const neutralPitch = -Math.atan2(cameraOffset.y, cameraOffset.z - lookOffset.z);
    aimAngles.x = neutralPitch + (aimAngles.x - neutralPitch) * 0.6;
    aimAngles.z = THREE.MathUtils.clamp(plane.rotation.z * 0.7, -rollLimit, rollLimit);
    aimRotation.setFromEuler(aimAngles);
    camera.quaternion.slerp(aimRotation, 1 - Math.exp(-5 * dt));

    // 每幀將震幅加到追尾位置，避免隨機偏移累積成攝影機漂移。
    if (shakeRemaining > 0) {
      const amplitude = shakeIntensity * shakeRemaining / shakeDuration;
      camera.position.x += THREE.MathUtils.randFloat(-amplitude, amplitude);
      camera.position.y += THREE.MathUtils.randFloat(-amplitude, amplitude);
      camera.position.z += THREE.MathUtils.randFloat(-amplitude, amplitude) * 0.4;
      shakeRemaining = Math.max(0, shakeRemaining - dt);
    }

    sky.position.copy(camera.position);
  }

  function setFov(fov) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  const clearColor = new THREE.Color(HORIZON_COLOR);
  const stormColor = new THREE.Color(0x6b7482);
  const skyTint = new THREE.Color(0x7d8794);

  /**
   * 亂流視線變差：level 0～1。霧拉近並變灰、天空與光線變暗。
   * fogFar 是 level=1 時的霧終點（越小越看不遠）。
   */
  function setStorm(level, fogFar = 140) {
    const t = THREE.MathUtils.clamp(level, 0, 1);
    scene.fog.near = THREE.MathUtils.lerp(FOG_NEAR, 12, t);
    scene.fog.far = THREE.MathUtils.lerp(FOG_FAR, fogFar, t);
    scene.fog.color.copy(clearColor).lerp(stormColor, t);
    sky.material.color.setRGB(1, 1, 1).lerp(skyTint, t);
    hemisphere.intensity = 1.55 * (1 - 0.3 * t);
    sun.intensity = 2 * (1 - 0.5 * t);
  }

  function setShield(visible) {
    shield.visible = visible;
  }

  function shake(intensity, duration) {
    shakeIntensity = intensity;
    shakeDuration = duration;
    shakeRemaining = duration;
  }

  function render() {
    renderer.render(scene, camera);
  }

  function resize() {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    camera.aspect = width / height;
    // 窄畫面縮短視線前置距離，並保留翼尖與前方航道所需的水平視野。
    lookOffset.z = -6 * Math.min(1, camera.aspect);
    camera.zoom = Math.min(1, camera.aspect / 0.9);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    // CSS 負責畫布版面，這裡只調整 WebGL 的繪圖緩衝區。
    renderer.setSize(width, height, false);
  }

  window.addEventListener('resize', resize);
  resize();
  camera.lookAt(lookOffset);
  return { scene, camera, renderer, plane, update, setFov, setShield, setStorm, shake, render, resize };
}
