import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { proceduralCanvases, buildAtlas, loadPack } from './textures.js';
import { buildSurfaces, computeGridFrame, normLabel, recipeFor, inPoly, THEMES } from './room.js';
import { makeSurfaceMaterial, shared, MAX_TOUCHES } from './material.js';
import { makeSimRoom } from './simRoom.js';

// ---------- 설정 ----------
const settings = { theme: 'overworld', blockSize: 0.25, includeGlobal: false, occlusion: false };
const TOUCH_DIST = 0.04; // 손끝이 표면에서 이만큼 가까우면 '만짐'(m)
const OCCLUSION_OFFSET = 0.03; // 깊이 가림을 켰을 때 표면을 방 안쪽으로 당기는 거리(m)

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

const roomGroup = new THREE.Group();
scene.add(roomGroup);

// ---------- 시간 / 텍스처 ----------
const T0 = performance.now();
const now = () => (performance.now() - T0) / 1000;

let canvases = proceduralCanvases();
let packNames = new Set();
let atlas = null;
function setAtlas() {
  atlas?.texture.dispose();
  atlas = buildAtlas(canvases, packNames);
  shared.uAtlas.value = atlas.texture;
  shared.uAtlasGrid.value.set(atlas.cols, atlas.rows, atlas.px);
}
setAtlas();

// ---------- 상태 ----------
let rawSurfaces = makeSimRoom();
let gridFrame = null;      // 격자 좌표계 (Matrix4)
let gridInv = new THREE.Matrix4();
let surfaces = [];         // buildSurfaces 결과 + mesh
let touches = [];          // 격자 좌표계 위치 + 시각
let inXR = false;

function rebuild() {
  if (!gridFrame && rawSurfaces.length) {
    gridFrame = computeGridFrame(rawSurfaces);
    gridInv = gridFrame.clone().invert();
    shared.uGridInv.value.copy(gridInv);
  }
  for (const s of surfaces) { roomGroup.remove(s.mesh); s.geometry.dispose(); s.mesh.material.dispose(); }
  surfaces = buildSurfaces(rawSurfaces, {
    includeGlobal: settings.includeGlobal,
    surfaceOffset: inXR && settings.occlusion ? OCCLUSION_OFFSET : 0,
  });
  for (const s of surfaces) {
    const mat = makeSurfaceMaterial(recipeFor(settings.theme, s.label), atlas, { behind: s.label === 'global mesh' });
    const mesh = new THREE.Mesh(s.geometry, mat);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(s.matrix);
    mesh.updateMatrixWorld(true);
    if (mat.transparent) mesh.renderOrder = 1;
    s.mesh = mesh;
    s.inv = s.matrix.clone().invert();
    roomGroup.add(mesh);
  }
  ui.count.textContent = String(surfaces.length);
}

function syncTouches() {
  const arr = shared.uTouch.value;
  touches.forEach((t, i) => arr[i].set(t.x, t.y, t.z, t.t));
  shared.uTouchN.value = touches.length;
}

// ---------- 소리 ----------
let audio = null;
function ensureAudio() {
  if (!audio) { try { audio = new AudioContext(); } catch { /* 소리 없이 진행 */ } }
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

// ---------- 효과: 빛 입자, 퍼지는 고리 ----------
const particles = [];
const sparkGeo = new THREE.BoxGeometry(0.008, 0.008, 0.008);
const sparkMat = new THREE.MeshBasicMaterial({ color: 0xe6f6ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
function sparks(point, normal) {
  for (let n = 0; n < 28; n++) {
    const m = new THREE.Mesh(sparkGeo, sparkMat);
    m.position.copy(point);
    const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(0.4 + Math.random() * 0.8);
    v.addScaledVector(normal, 0.5);
    m.userData = { v, life: 0.4 + Math.random() * 0.5 };
    scene.add(m);
    particles.push(m);
  }
}
const rings = [];
function ring(point, normal) {
  for (const [delay, width] of [[0, 0.06], [0.18, 0.025]]) {
    const r = new THREE.Mesh(
      new THREE.RingGeometry(1 - width, 1, 64),
      new THREE.MeshBasicMaterial({ color: 0xeaf7ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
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
    u.v.y -= 0.6 * dt;
    p.position.addScaledVector(u.v, dt);
    p.scale.multiplyScalar(1 - dt * 1.2);
    if (u.life <= 0) { scene.remove(p); particles.splice(i, 1); }
  }
  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i], u = r.userData;
    u.age += dt;
    if (u.age < 0) continue;
    const k = u.age / u.life;
    r.scale.setScalar(Math.max(0.001, u.age * shared.uSpeed.value));
    r.material.opacity = 0.9 * (1 - k) * (1 - k);
    if (k >= 1) { scene.remove(r); r.geometry.dispose(); r.material.dispose(); rings.splice(i, 1); }
  }
}

// ---------- 만지기 → 나노 확산 ----------
let firstTouchDone = false;
function touchAt(worldPoint, worldNormal, source) {
  const g = worldPoint.clone().applyMatrix4(gridInv);
  touches.push({ x: g.x, y: g.y, z: g.z, t: now() });
  if (touches.length > MAX_TOUCHES) touches.shift();
  syncTouches();
  ring(worldPoint, worldNormal);
  sparks(worldPoint, worldNormal);
  shimmer();
  source?.gamepad?.hapticActuators?.[0]?.pulse?.(0.5, 60);
  if (!firstTouchDone) { firstTouchDone = true; if (noticeKind === 'touch') hideNotice(); }
}

function hideAll() { touches = []; syncTouches(); }

// 손끝/컨트롤러 끝이 실제 표면에 닿았는지: 평면은 다각형 안 + 거리, 가구는 상자 표면까지 거리
const _l = new THREE.Vector3();
function probe(worldPos) {
  let best = null, bestD = TOUCH_DIST;
  for (const s of surfaces) {
    if (s.label === 'global mesh') continue;
    _l.copy(worldPos).applyMatrix4(s.inv);
    if (s.kind === 'plane') {
      const d = Math.abs(_l.y);
      if (d < bestD && inPoly(_l.x, _l.z, s.polygon)) {
        bestD = d;
        best = new THREE.Vector3().setFromMatrixColumn(s.matrix, 1).normalize();
      }
    } else {
      const b = s.box;
      const out = Math.hypot(Math.max(b.min.x - _l.x, 0, _l.x - b.max.x), Math.max(b.min.y - _l.y, 0, _l.y - b.max.y), Math.max(b.min.z - _l.z, 0, _l.z - b.max.z));
      if (out >= bestD) continue;
      // 가장 가까운 면의 방향
      const faces = [[b.min.x - _l.x, -1, 0, 0], [_l.x - b.max.x, 1, 0, 0], [b.min.y - _l.y, 0, -1, 0], [_l.y - b.max.y, 0, 1, 0], [b.min.z - _l.z, 0, 0, -1], [_l.z - b.max.z, 0, 0, 1]];
      faces.sort((a, c) => c[0] - a[0]);
      const [d, nx, ny, nz] = faces[0];
      if (Math.abs(d) < bestD) {
        bestD = Math.abs(d);
        best = new THREE.Vector3(nx, ny, nz).transformDirection(s.matrix);
      }
    }
  }
  return best;
}

const touchers = [];
function pollTouch() {
  const t = now();
  for (const tc of touchers) {
    const o = tc.get();
    if (!o) { tc.inContact = false; continue; }
    const p = o.getWorldPosition(new THREE.Vector3());
    const n = probe(p);
    const was = tc.inContact;
    tc.inContact = !!n;
    if (!n || was || t - tc.last < 0.3) continue; // 닿는 순간에만 한 번
    tc.last = t;
    touchAt(p, n, tc.source());
  }
}

// 멀리 있는 곳: 가리키고 트리거/집기 (또는 PC에서 클릭)
const raycaster = new THREE.Raycaster();
function pointAt(hit, source) {
  if (!hit) return;
  const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  touchAt(hit.point, n, source);
}
function castFrom(origin, dir) {
  raycaster.set(origin, dir);
  raycaster.far = 10;
  return raycaster.intersectObjects(roomGroup.children, false)[0];
}

let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (inXR || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  ensureAudio();
  const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  pointAt(raycaster.intersectObjects(roomGroup.children, false)[0], null);
});

// ---------- 컨트롤러 / 손 ----------
for (const idx of [0, 1]) {
  const c = renderer.xr.getController(idx);
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 }),
  );
  line.scale.z = 3;
  c.add(line);
  const tmpM = new THREE.Matrix4();
  c.addEventListener('selectstart', () => {
    tmpM.identity().extractRotation(c.matrixWorld);
    const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
    pointAt(castFrom(o, new THREE.Vector3(0, 0, -1).applyMatrix4(tmpM)), c.userData.source);
  });
  c.addEventListener('connected', (e) => { c.userData.source = e.data; c.userData.hand = !!e.data.hand; line.visible = !e.data.hand; });
  c.addEventListener('disconnected', () => { c.userData.source = null; });
  scene.add(c);

  const grip = renderer.xr.getControllerGrip(idx);
  const tip = new THREE.Object3D();
  tip.position.set(0, -0.02, -0.06);
  grip.add(tip);
  scene.add(grip);
  touchers.push({ get: () => (c.userData.source && !c.userData.hand ? tip : null), source: () => c.userData.source, last: -9 });

  const hand = renderer.xr.getHand(idx);
  scene.add(hand);
  touchers.push({ get: () => (c.userData.hand ? hand.joints?.['index-finger-tip'] || null : null), source: () => null, last: -9 });
}

// B/Y 버튼: 테마 켜기/끄기 (실제 방과 비교)
const prevButtons = new Map();
function pollGamepads(session) {
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp || src.hand) continue;
    const prev = prevButtons.get(src) || [];
    const pressed = gp.buttons.map((b) => b.pressed);
    if (pressed[5] && !prev[5]) roomGroup.visible = !roomGroup.visible;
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
  notice = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.27), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false }));
  notice.renderOrder = 10;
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
  rawSurfaces = out;
  console.log('[questmr] 방 데이터', out.map((s) => s.kind + ':' + s.label).join(', '));
  rebuild();
  if (noticeKind === 'room') hideNotice();
  if (!touchNoticeShown && !firstTouchDone) {
    touchNoticeShown = true;
    showNotice('벽, 바닥, 물건을 손으로 만져 보세요.\n만진 곳부터 방이 바뀌어요.', 'touch');
  }
}

// ---------- 루프 ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop((t, frame) => {
  const dt = Math.min(clock.getDelta(), 0.05);
  shared.uTime.value = now();
  if (frame) {
    const session = renderer.xr.getSession();
    readRoom(frame, renderer.xr.getReferenceSpace());
    pollGamepads(session);
    pollTouch();
    const since = performance.now() - xrStart;
    if (!rawSurfaces.length && since > 2500 && !askedCapture && session.initiateRoomCapture) {
      askedCapture = true;
      session.initiateRoomCapture().catch(() => {});
    }
    if (!rawSurfaces.length && since > 4000 && !roomNoticeShown) {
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
  enter: $('enter'), status: $('status'), theme: $('theme'), size: $('size'), global: $('global'), occl: $('occlusion'),
  pack: $('pack'), packStatus: $('packStatus'), resetPack: $('resetPack'), count: $('count'),
  hide: $('hideAll'), showAll: $('showAll'), panel: $('panel'), toggle: $('toggle'),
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
segmented(ui.size, String(settings.blockSize), (v) => { settings.blockSize = parseFloat(v); shared.uBS.value = settings.blockSize; });
shared.uBS.value = settings.blockSize;
ui.global.checked = settings.includeGlobal;
ui.global.onchange = () => { settings.includeGlobal = ui.global.checked; rebuild(); };
ui.occl.checked = settings.occlusion;
ui.occl.onchange = () => { settings.occlusion = ui.occl.checked; };
ui.hide.onclick = hideAll;
ui.showAll.onclick = () => {
  const p = new THREE.Vector3(0, 1.2, 0).applyMatrix4(gridFrame || new THREE.Matrix4());
  touchAt(p, new THREE.Vector3(0, 1, 0), null);
};
ui.toggle.onclick = () => {
  const collapsed = ui.panel.classList.toggle('collapsed');
  ui.toggle.setAttribute('aria-expanded', String(!collapsed));
  ui.toggle.setAttribute('aria-label', collapsed ? '패널 펼치기' : '패널 접기');
};

function applyCanvases(next, fromPack) {
  canvases = next;
  packNames = fromPack;
  setAtlas();
  rebuild();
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
    const init = {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['plane-detection', 'mesh-detection', 'hand-tracking'],
    };
    if (settings.occlusion) {
      init.optionalFeatures.push('depth-sensing');
      init.depthSensing = { usagePreference: ['gpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32', 'unsigned-short'] };
    }
    const session = await navigator.xr.requestSession('immersive-ar', init);
    renderer.xr.setReferenceSpaceType('local-floor');
    await renderer.xr.setSession(session);
    inXR = true;
    scene.background = null;
    rawSurfaces = []; gridFrame = null; touches = []; syncTouches(); rebuild();
    lastSig = ''; xrStart = performance.now(); askedCapture = false; roomNoticeShown = false; touchNoticeShown = false; firstTouchDone = false;
    document.body.classList.add('in-xr');
    session.addEventListener('end', () => {
      inXR = false;
      hideNotice();
      document.body.classList.remove('in-xr');
      scene.background = SKY;
      roomGroup.visible = true;
      rawSurfaces = makeSimRoom(); gridFrame = null; touches = []; syncTouches();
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
    touchAt(new THREE.Vector3(0.3, 0, -0.2), new THREE.Vector3(0, 1, 0), null);
  }, 700);
}

(async () => {
  const ok = navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  if (ok) {
    ui.enter.disabled = false;
    $('statusRow').classList.add('ready');
    ui.status.textContent = '준비됐어요. 들어가서 벽이나 바닥을 만지면 그곳부터 방이 바뀌어요.';
    ui.enter.onclick = enterXR;
  } else {
    ui.status.textContent = '지금은 가상 방 미리보기예요. 아무 곳이나 클릭하면 그곳부터 방이 바뀌어요.';
  }
})();

rebuild();
demoTouch();
