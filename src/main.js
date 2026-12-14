import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BLOCKS, BLOCK_LABELS, proceduralCanvases, buildMaterials, loadPack } from './textures.js';
import { buildVoxels, computeGridFrame, normLabel, THEMES } from './voxelizer.js';
import { makeSimRoom } from './simRoom.js';

// ---------- 설정 ----------
const settings = { theme: 'overworld', blockSize: 0.25, includeGlobal: false };
const PLACEABLE = Object.keys(BLOCKS);
let selected = 'oak_planks';

// 나노 확산 효과
const WAVE_SPEED = 1.4;   // 초당 퍼지는 거리(m)
const BUILD_TIME = 1.1;   // 블록 하나가 조립되는 시간(초)
const HIDDEN = 1e9;       // 아직 안 드러난 블록
const TOUCH_DIST = 0.045; // 손끝이 표면에서 이만큼 가까우면 '만짐'

// ---------- 렌더러 / 장면 ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const SKY = new THREE.Color(0xdfe3e8);
scene.background = SKY;
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.02, 100);
camera.position.set(1.2, 1.6, 1.0);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(-0.2, 0.9, -0.6);
controls.enableDamping = true;
controls.update();

const world = new THREE.Group();
scene.add(world);

// ---------- 시간 ----------
const T0 = performance.now();
const now = () => (performance.now() - T0) / 1000;
const nano = { uTime: { value: 0 }, uDur: { value: BUILD_TIME } };

// ---------- 재질 (나노 조립 셰이더) ----------
// 각 블록 인스턴스는 aReveal(드러나기 시작하는 시각)을 가집니다.
// 시작 전엔 안 보이고, 시작하면 빛나는 테두리가 먼저 생긴 뒤 픽셀이 하나씩 채워집니다.
function nanoify(mats) {
  const seen = new Set();
  for (const arr of Object.values(mats)) for (const m of arr) {
    if (seen.has(m)) continue;
    seen.add(m);
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = nano.uTime;
      shader.uniforms.uDur = nano.uDur;
      shader.vertexShader = `attribute float aReveal;
uniform float uTime; uniform float uDur;
varying float vReveal; varying vec2 vBoxUv;
` + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  float rp = clamp((uTime - aReveal) / uDur, 0.0, 1.0);
  vReveal = rp;
  vBoxUv = uv;
  float s = rp <= 0.0 ? 0.0 : (rp < 0.3 ? mix(0.2, 1.06, smoothstep(0.0, 0.3, rp)) : mix(1.06, 1.0, smoothstep(0.3, 0.6, rp)));
  transformed *= s;`);
      shader.fragmentShader = `uniform float uTime;
varying float vReveal; varying vec2 vBoxUv;
float nanoHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
` + shader.fragmentShader.replace('#include <opaque_fragment>', `
  {
    vec2 e2 = abs(vBoxUv - 0.5) * 2.0;
    float edge = smoothstep(0.84, 0.96, max(e2.x, e2.y));
    float fillP = smoothstep(0.15, 0.85, vReveal);
    float glow = 1.0 - smoothstep(0.45, 1.0, vReveal);
    float cell = nanoHash(floor(vBoxUv * 16.0));
    if (vReveal < 0.999 && cell > fillP * 1.15 && edge < 0.5) discard;
    vec3 nanoCol = vec3(0.86, 0.95, 1.0);
    float scan = step(0.9, fract(vBoxUv.y * 8.0 - uTime * 3.0)) * glow * 0.5;
    outgoingLight = mix(nanoCol * 0.35, outgoingLight, smoothstep(0.2, 0.9, vReveal));
    outgoingLight += nanoCol * (edge * glow * 1.8 + scan);
  }
  #include <opaque_fragment>`);
    };
    m.customProgramCacheKey = () => 'nano1';
  }
  return mats;
}

let canvases = proceduralCanvases();
let materials = nanoify(buildMaterials(canvases));

function boxGeometry(size) {
  const g = new THREE.BoxGeometry(size, size, size);
  // 마인크래프트식 면 명암: 위 밝고, 옆은 조금 어둡고, 아래가 가장 어두움
  const shade = [0.6, 0.6, 1.0, 0.5, 0.8, 0.8].map((v) => Math.pow(v, 2.2));
  const cols = new Float32Array(24 * 3);
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) cols.set([shade[f], shade[f], shade[f]], (f * 4 + v) * 3);
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}
let geom = boxGeometry(settings.blockSize);

// ---------- 상태 ----------
let surfaces = makeSimRoom();
let gridFrame = null;
let current = new Map(); // key -> {i,j,k,block}
const edits = new Map(); // key -> block | null(부숨)
let touches = [];        // {x,y,z: 격자 좌표계 위치(m), t: 시각}
const placedAt = new Map(); // 직접 놓은 블록: key -> 시각
let inXR = false;

function hash1(i, j, k) {
  let h = Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function revealFrom(touch, cx, cy, cz, i, j, k) {
  const d = Math.hypot(cx - touch.x, cy - touch.y, cz - touch.z);
  return touch.t + d / WAVE_SPEED + hash1(i, j, k) * 0.22;
}

function rebuild() {
  if (!gridFrame && surfaces.length) gridFrame = computeGridFrame(surfaces);
  if (!gridFrame) return;
  world.position.copy(gridFrame.origin);
  world.quaternion.copy(gridFrame.quat);
  world.updateMatrixWorld(true);
  current = buildVoxels(surfaces, gridFrame, settings);
  for (const [key, b] of edits) {
    if (b === null) current.delete(key);
    else {
      const [i, j, k] = key.split(',').map(Number);
      current.set(key, { i, j, k, block: b });
    }
  }
  renderVoxels();
}

const _m = new THREE.Matrix4();
function renderVoxels() {
  for (const c of [...world.children]) { world.remove(c); c.geometry?.dispose(); c.dispose?.(); }
  const groups = {};
  for (const [key, v] of current) (groups[v.block] ||= []).push([key, v]);
  const bs = settings.blockSize;
  let total = 0;
  for (const [block, list] of Object.entries(groups)) {
    const n = list.length;
    const mesh = new THREE.InstancedMesh(geom, materials[block], n);
    const reveal = new Float32Array(n);
    const centers = new Float32Array(n * 3);
    list.forEach(([key, v], idx) => {
      const cx = (v.i + 0.5) * bs, cy = (v.j + 0.5) * bs, cz = (v.k + 0.5) * bs;
      centers.set([cx, cy, cz], idx * 3);
      mesh.setMatrixAt(idx, _m.makeTranslation(cx, cy, cz));
      let r = placedAt.has(key) ? placedAt.get(key) : HIDDEN;
      for (const t of touches) r = Math.min(r, revealFrom(t, cx, cy, cz, v.i, v.j, v.k));
      reveal[idx] = r;
    });
    // 같은 geometry를 여러 InstancedMesh가 공유하므로, 인스턴스 속성은 메쉬마다 복제한 geometry에 붙입니다.
    const g = geom.clone();
    g.setAttribute('aReveal', new THREE.InstancedBufferAttribute(reveal, 1));
    mesh.geometry = g;
    mesh.userData = { keys: list.map((e) => e[0]), block, reveal, centers, ijk: list.map((e) => e[1]) };
    if (BLOCKS[block].transparent) mesh.renderOrder = 1;
    mesh.frustumCulled = false;
    world.add(mesh);
    total += n;
  }
  ui.count.textContent = total.toLocaleString();
}

// 만진 지점에서 퍼져 나가는 파동을 모든 블록에 반영
function applyTouch(touch) {
  for (const mesh of world.children) {
    const { reveal, centers, ijk } = mesh.userData;
    for (let idx = 0; idx < reveal.length; idx++) {
      const v = ijk[idx];
      const r = revealFrom(touch, centers[idx * 3], centers[idx * 3 + 1], centers[idx * 3 + 2], v.i, v.j, v.k);
      if (r < reveal[idx]) reveal[idx] = r;
    }
    mesh.geometry.attributes.aReveal.needsUpdate = true;
  }
}

function hideAll() {
  touches = [];
  placedAt.clear();
  renderVoxels();
}

// ---------- 소리 ----------
let audio = null;
function ensureAudio() {
  if (!audio) { try { audio = new AudioContext(); } catch { /* 소리 없이 진행 */ } }
}
function crunch(freq = 900) {
  if (!audio) return;
  const len = 0.09;
  const buf = audio.createBuffer(1, audio.sampleRate * len, audio.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
  const src = audio.createBufferSource();
  src.buffer = buf;
  const f = audio.createBiquadFilter();
  f.type = 'lowpass'; f.frequency.value = freq;
  const g = audio.createGain(); g.gain.value = 0.5;
  src.connect(f).connect(g).connect(audio.destination);
  src.start();
}
function shimmer() {
  if (!audio) return;
  const t = audio.currentTime;
  for (const [f0, f1, delay] of [[600, 2400, 0], [900, 3200, 0.05]]) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, t + delay);
    o.frequency.exponentialRampToValueAtTime(f1, t + delay + 0.5);
    g.gain.setValueAtTime(0.0001, t + delay);
    g.gain.exponentialRampToValueAtTime(0.12, t + delay + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.9);
    o.connect(g).connect(audio.destination);
    o.start(t + delay); o.stop(t + delay + 1);
  }
}

// ---------- 효과: 부서지는 조각, 빛 입자, 퍼지는 고리 ----------
const particles = [];
function burst(point, block) {
  for (let n = 0; n < 10; n++) {
    const m = new THREE.Mesh(geom, materials[block]);
    m.scale.setScalar(0.14 * (0.6 + Math.random() * 0.6));
    m.position.copy(point);
    m.userData = { v: new THREE.Vector3((Math.random() - 0.5) * 1.6, Math.random() * 1.8, (Math.random() - 0.5) * 1.6), life: 0.6 + Math.random() * 0.3, g: 6, shrink: 1.5 };
    scene.add(m);
    particles.push(m);
  }
}
const sparkGeo = new THREE.BoxGeometry(0.008, 0.008, 0.008);
const sparkMat = new THREE.MeshBasicMaterial({ color: 0xe6f6ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
function sparks(point, normal) {
  for (let n = 0; n < 28; n++) {
    const m = new THREE.Mesh(sparkGeo, sparkMat);
    m.position.copy(point);
    const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(0.4 + Math.random() * 0.8);
    v.addScaledVector(normal, 0.5);
    m.userData = { v, life: 0.4 + Math.random() * 0.5, g: 0.6, shrink: 1.2 };
    scene.add(m);
    particles.push(m);
  }
}
const rings = [];
function ring(point, normal) {
  for (const [delay, width] of [[0, 0.06], [0.18, 0.025]]) {
    const geo = new THREE.RingGeometry(1 - width, 1, 64);
    const mat = new THREE.MeshBasicMaterial({ color: 0xeaf7ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const r = new THREE.Mesh(geo, mat);
    r.position.copy(point).addScaledVector(normal, 0.006);
    r.lookAt(point.clone().add(normal));
    r.scale.setScalar(0.001);
    r.userData = { age: -delay, life: 1.6 };
    scene.add(r);
    rings.push(r);
  }
}
function updateEffects(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i], u = p.userData;
    u.life -= dt;
    u.v.y -= u.g * dt;
    p.position.addScaledVector(u.v, dt);
    p.scale.multiplyScalar(1 - dt * u.shrink);
    if (u.life <= 0) { scene.remove(p); particles.splice(i, 1); }
  }
  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i], u = r.userData;
    u.age += dt;
    if (u.age < 0) continue;
    const k = u.age / u.life;
    r.scale.setScalar(Math.max(0.001, u.age * WAVE_SPEED));
    r.material.opacity = 0.9 * (1 - k) * (1 - k);
    if (k >= 1) { scene.remove(r); r.geometry.dispose(); r.material.dispose(); rings.splice(i, 1); }
  }
}

// ---------- 만지기 → 나노 확산 ----------
let firstTouchDone = false;
function touchAt(worldPoint, worldNormal, source) {
  const local = world.worldToLocal(worldPoint.clone());
  const touch = { x: local.x, y: local.y, z: local.z, t: now() };
  touches.push(touch);
  if (touches.length > 48) touches.shift();
  applyTouch(touch);
  ring(worldPoint, worldNormal);
  sparks(worldPoint, worldNormal);
  shimmer();
  source?.gamepad?.hapticActuators?.[0]?.pulse?.(0.5, 60);
  if (!firstTouchDone) { firstTouchDone = true; if (noticeKind === 'touch') hideNotice(); }
}

function isRevealed(mesh, idx) { return mesh.userData.reveal[idx] <= now(); }

const _n = new THREE.Vector3();
function hitNormal(hit) {
  return _n.copy(hit.face.normal).transformDirection(world.matrixWorld).clone();
}

// 레이(트리거/집기/클릭): 드러난 블록이면 부수고, 아직 안 드러났으면 거기서 퍼지기 시작
function act(hit, mode, source) {
  if (!hit) return;
  const { keys } = hit.object.userData;
  const key = keys[hit.instanceId];
  const v = current.get(key);
  if (!v) return;
  if (!isRevealed(hit.object, hit.instanceId)) {
    touchAt(hit.point, hitNormal(hit), source);
    return;
  }
  if (mode === 'break') {
    edits.set(key, null);
    current.delete(key);
    burst(hit.point, v.block);
    crunch(700 + Math.random() * 400);
  } else {
    const n = hit.face.normal;
    const i = v.i + Math.round(n.x), j = v.j + Math.round(n.y), k = v.k + Math.round(n.z);
    const nk = i + ',' + j + ',' + k;
    if (current.has(nk)) return;
    edits.set(nk, selected);
    placedAt.set(nk, now());
    current.set(nk, { i, j, k, block: selected });
    crunch(1600);
  }
  renderVoxels();
}

const raycaster = new THREE.Raycaster();
function castFrom(origin, dir) {
  raycaster.set(origin, dir);
  raycaster.far = 8;
  return raycaster.intersectObjects(world.children, false)[0];
}

// 손끝/컨트롤러 끝이 블록 표면에 닿았는지 확인
const _local = new THREE.Vector3();
function probe(worldPos) {
  if (!world.children.length) return null;
  const bs = settings.blockSize;
  world.worldToLocal(_local.copy(worldPos));
  const ci = Math.floor(_local.x / bs), cj = Math.floor(_local.y / bs), ck = Math.floor(_local.z / bs);
  let best = null, bestD = TOUCH_DIST;
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
    const i = ci + di, j = cj + dj, k = ck + dk;
    if (!current.has(i + ',' + j + ',' + k)) continue;
    const dx = Math.max(i * bs - _local.x, 0, _local.x - (i + 1) * bs);
    const dy = Math.max(j * bs - _local.y, 0, _local.y - (j + 1) * bs);
    const dz = Math.max(k * bs - _local.z, 0, _local.z - (k + 1) * bs);
    const d = Math.hypot(dx, dy, dz);
    if (d <= bestD) {
      bestD = d;
      // 표면 방향(가장 많이 떨어진 축)
      const cx = (i + 0.5) * bs, cy = (j + 0.5) * bs, cz = (k + 0.5) * bs;
      const ox = _local.x - cx, oy = _local.y - cy, oz = _local.z - cz;
      const ax = Math.abs(ox), ay = Math.abs(oy), az = Math.abs(oz);
      const n = ax >= ay && ax >= az ? new THREE.Vector3(Math.sign(ox), 0, 0) : ay >= az ? new THREE.Vector3(0, Math.sign(oy), 0) : new THREE.Vector3(0, 0, Math.sign(oz));
      best = n.transformDirection(world.matrixWorld);
    }
  }
  return best;
}

const touchers = []; // {obj, source, last, lastPos}
function pollTouch() {
  const t = now();
  for (const tc of touchers) {
    const o = tc.get();
    if (!o) continue;
    const p = o.getWorldPosition(new THREE.Vector3());
    const n = probe(p);
    // 닿는 순간에만 한 번 (계속 대고 있으면 반복하지 않음)
    const was = tc.inContact;
    tc.inContact = !!n;
    if (!n || was || t - tc.last < 0.3) continue;
    tc.last = t;
    touchAt(p, n, tc.source());
  }
}

// PC 미리보기: 클릭 = 퍼지기/부수기, 오른쪽 클릭 = 놓기
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
renderer.domElement.addEventListener('pointerup', (e) => {
  if (inXR || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  ensureAudio();
  const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(world.children, false)[0];
  act(hit, e.button === 2 ? 'place' : 'break');
});

// ---------- 컨트롤러 / 손 ----------
const controllers = [0, 1].map((idx) => {
  const c = renderer.xr.getController(idx);
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }),
  );
  line.scale.z = 3;
  c.add(line);
  const held = new THREE.Mesh(geom, materials[selected]);
  held.scale.setScalar(0.06 / settings.blockSize);
  held.position.set(0, -0.04, -0.1);
  held.rotation.set(0.5, 0.7, 0);
  c.add(held);
  c.userData.held = held;
  const tmpM = new THREE.Matrix4();
  const cast = () => {
    tmpM.identity().extractRotation(c.matrixWorld);
    const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
    const d = new THREE.Vector3(0, 0, -1).applyMatrix4(tmpM);
    return castFrom(o, d);
  };
  c.addEventListener('selectstart', () => act(cast(), 'break', c.userData.source));
  c.addEventListener('squeezestart', () => act(cast(), 'place', c.userData.source));
  c.addEventListener('connected', (e) => {
    c.userData.source = e.data;
    c.userData.hand = !!e.data.hand;
    line.visible = !e.data.hand;
    held.visible = !e.data.hand;
  });
  c.addEventListener('disconnected', () => { c.userData.source = null; });
  scene.add(c);

  // 컨트롤러 몸통 끝으로 만지기
  const grip = renderer.xr.getControllerGrip(idx);
  const tip = new THREE.Object3D();
  tip.position.set(0, -0.02, -0.06);
  grip.add(tip);
  scene.add(grip);
  touchers.push({ get: () => (c.userData.source && !c.userData.hand ? tip : null), source: () => c.userData.source, last: -9 });

  // 손 추적: 검지 끝으로 만지기
  const hand = renderer.xr.getHand(idx);
  scene.add(hand);
  touchers.push({ get: () => (c.userData.hand ? hand.joints?.['index-finger-tip'] || null : null), source: () => null, last: -9 });
  return c;
});

function refreshHeld() {
  for (const c of controllers) {
    c.userData.held.material = materials[selected];
    c.userData.held.geometry = geom;
    c.userData.held.scale.setScalar(0.06 / settings.blockSize);
  }
  ui.selected.textContent = BLOCK_LABELS[selected];
}

// A/X 버튼: 놓을 블록 바꾸기, B/Y 버튼: 블록 켜기/끄기(실제 방과 비교)
const prevButtons = new Map();
function pollGamepads(session) {
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp || src.hand) continue;
    const prev = prevButtons.get(src) || [];
    const pressed = gp.buttons.map((b) => b.pressed);
    if (pressed[4] && !prev[4]) {
      selected = PLACEABLE[(PLACEABLE.indexOf(selected) + 1) % PLACEABLE.length];
      refreshHeld();
      crunch(2200);
    }
    if (pressed[5] && !prev[5]) world.visible = !world.visible;
    prevButtons.set(src, pressed);
  }
}

// ---------- 안내 문구(VR 안) ----------
let notice = null, noticeKind = null;
function showNotice(text, kind) {
  hideNotice();
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 300;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.beginPath(); ctx.roundRect(6, 6, c.width - 12, c.height - 12, 56); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,1)'; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = '#0a0a0a'; ctx.font = '600 42px Pretendard, sans-serif'; ctx.textAlign = 'center';
  text.split('\n').forEach((l, i, a) => ctx.fillText(l, c.width / 2, c.height / 2 + (i - (a.length - 1) / 2) * 62 + 14));
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  notice = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.27), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  const xrCam = renderer.xr.getCamera();
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCam.quaternion); dir.y = 0; dir.normalize();
  notice.position.copy(xrCam.position).addScaledVector(dir, 0.9);
  notice.position.y -= 0.15;
  notice.lookAt(xrCam.position);
  scene.add(notice);
  noticeKind = kind;
}
function hideNotice() { if (notice) { scene.remove(notice); notice = null; noticeKind = null; } }

// ---------- XR 방 데이터 읽기 ----------
let lastSig = '', lastBuild = 0, xrStart = 0, askedCapture = false, roomNoticeShown = false, touchNoticeShown = false;
function readRoom(frame, ref) {
  const planes = frame.detectedPlanes, meshes = frame.detectedMeshes;
  let sig = '';
  if (planes) for (const p of planes) sig += p.lastChangedTime + ',';
  sig += '|';
  if (meshes) for (const m of meshes) sig += m.lastChangedTime + ',';
  if (sig === lastSig || performance.now() - lastBuild < 300) return;

  const out = [];
  let missing = false;
  if (planes) for (const p of planes) {
    const pose = frame.getPose(p.planeSpace, ref);
    if (!pose) { missing = true; continue; }
    out.push({ kind: 'plane', label: normLabel(p.semanticLabel), matrix: new THREE.Matrix4().fromArray(pose.transform.matrix), polygon: p.polygon });
  }
  if (meshes) for (const m of meshes) {
    const pose = frame.getPose(m.meshSpace, ref);
    if (!pose) { missing = true; continue; }
    out.push({ kind: 'mesh', label: normLabel(m.semanticLabel), matrix: new THREE.Matrix4().fromArray(pose.transform.matrix), vertices: m.vertices, indices: m.indices });
  }
  if (missing || !out.length) return;
  lastSig = sig;
  lastBuild = performance.now();
  surfaces = out;
  console.log('[questmr] 방 데이터', out.map((s) => s.kind + ':' + s.label).join(', '));
  rebuild();
  if (noticeKind === 'room') hideNotice();
  if (!touchNoticeShown && !firstTouchDone) {
    touchNoticeShown = true;
    showNotice('벽, 바닥, 물건을 손으로 만져 보세요.\n만진 곳에서 블록이 퍼져 나가요.', 'touch');
  }
}

// ---------- 루프 ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop((t, frame) => {
  const dt = Math.min(clock.getDelta(), 0.05);
  nano.uTime.value = now();
  if (frame) {
    const session = renderer.xr.getSession();
    const ref = renderer.xr.getReferenceSpace();
    readRoom(frame, ref);
    pollGamepads(session);
    pollTouch();
    const since = performance.now() - xrStart;
    if (!surfaces.length && since > 2500 && !askedCapture && session.initiateRoomCapture) {
      askedCapture = true;
      session.initiateRoomCapture().catch(() => {});
    }
    if (!surfaces.length && since > 4000 && !roomNoticeShown) {
      roomNoticeShown = true;
      showNotice('방 정보를 아직 못 받았어요.\n퀘스트 설정 > 물리적 공간 > 공간 설정을 먼저 해 주세요.', 'room');
    }
  } else {
    controls.update();
  }
  updateEffects(dt);
  renderer.render(scene, camera);
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- UI ----------
const $ = (id) => document.getElementById(id);
const ui = {
  enter: $('enter'), status: $('status'), theme: $('theme'), size: $('size'), global: $('global'),
  pack: $('pack'), packStatus: $('packStatus'), resetPack: $('resetPack'), count: $('count'),
  selected: $('selected'), reset: $('reset'), hide: $('hideAll'), panel: $('panel'), toggle: $('toggle'),
};

function segmented(group, value, onPick) {
  const sync = (v) => group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  sync(value);
  group.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    sync(b.dataset.v);
    onPick(b.dataset.v);
  });
}
for (const [id, t] of Object.entries(THEMES)) {
  const b = document.createElement('button');
  b.dataset.v = id;
  b.textContent = t.name;
  ui.theme.appendChild(b);
}
segmented(ui.theme, settings.theme, (v) => { settings.theme = v; rebuild(); });
segmented(ui.size, String(settings.blockSize), (v) => {
  settings.blockSize = parseFloat(v);
  geom = boxGeometry(settings.blockSize);
  edits.clear();
  placedAt.clear();
  refreshHeld();
  rebuild();
});
ui.global.checked = settings.includeGlobal;
ui.global.onchange = () => { settings.includeGlobal = ui.global.checked; rebuild(); };
ui.reset.onclick = () => { edits.clear(); placedAt.clear(); rebuild(); };
ui.hide.onclick = hideAll;
ui.toggle.onclick = () => {
  const collapsed = ui.panel.classList.toggle('collapsed');
  ui.toggle.setAttribute('aria-expanded', String(!collapsed));
  ui.toggle.setAttribute('aria-label', collapsed ? '패널 펼치기' : '패널 접기');
};

function applyCanvases(next, fromPack) {
  canvases = next;
  materials = nanoify(buildMaterials(canvases, fromPack));
  refreshHeld();
  renderVoxels();
}
ui.pack.onchange = async () => {
  const file = ui.pack.files[0];
  if (!file) return;
  ui.packStatus.textContent = '불러오는 중…';
  try {
    const found = await loadPack(file);
    const n = Object.keys(found).length;
    if (!n) { ui.packStatus.textContent = '이 파일에서 블록 텍스처를 못 찾았어요.'; return; }
    applyCanvases({ ...proceduralCanvases(), ...found }, new Set(Object.keys(found)));
    ui.packStatus.textContent = `${file.name}: 텍스처 ${n}개 적용됨`;
    ui.resetPack.hidden = false;
  } catch (err) {
    console.error(err);
    ui.packStatus.textContent = '파일을 읽지 못했어요. .zip 또는 .jar 파일인지 확인해 주세요.';
  }
};
ui.resetPack.onclick = () => {
  applyCanvases(proceduralCanvases(), new Set());
  ui.packStatus.textContent = '기본 픽셀 텍스처 사용 중';
  ui.resetPack.hidden = true;
  ui.pack.value = '';
};

async function enterXR() {
  ensureAudio();
  try {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['plane-detection', 'mesh-detection', 'hand-tracking'],
    });
    renderer.xr.setReferenceSpaceType('local-floor');
    await renderer.xr.setSession(session);
    inXR = true;
    scene.background = null;
    surfaces = []; gridFrame = null; edits.clear(); placedAt.clear(); touches = []; current = new Map(); renderVoxels();
    lastSig = ''; xrStart = performance.now(); askedCapture = false; roomNoticeShown = false; touchNoticeShown = false; firstTouchDone = false;
    document.body.classList.add('in-xr');
    session.addEventListener('end', () => {
      inXR = false;
      hideNotice();
      document.body.classList.remove('in-xr');
      scene.background = SKY;
      world.visible = true;
      surfaces = makeSimRoom(); gridFrame = null; edits.clear(); placedAt.clear(); touches = [];
      rebuild();
      demoTouch();
    });
  } catch (err) {
    console.error(err);
    ui.status.textContent = '혼합현실을 시작하지 못했어요: ' + (err.message || err);
  }
}

// 미리보기에서는 바닥 한가운데를 한 번 만진 것처럼 보여줍니다.
function demoTouch() {
  setTimeout(() => {
    if (inXR || touches.length) return;
    const p = new THREE.Vector3(0.3, 0, -0.2);
    touchAt(p, new THREE.Vector3(0, 1, 0), null);
  }, 700);
}

(async () => {
  const ok = navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  if (ok) {
    ui.enter.disabled = false;
    $('statusRow').classList.add('ready');
    ui.status.textContent = '준비됐어요. 들어가서 벽이나 바닥을 만지면 블록이 퍼져 나가요.';
    ui.enter.onclick = enterXR;
  } else {
    ui.status.textContent = '지금은 가상 방 미리보기예요. 아무 곳이나 클릭하면 블록이 퍼져 나가요.';
  }
})();

refreshHeld();
rebuild();
demoTouch();
