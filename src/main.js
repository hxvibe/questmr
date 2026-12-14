import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { proceduralCanvases, buildAtlas, loadPack } from './textures.js';
import { buildSurfaces, groupRooms, normLabel, recipeFor, inPoly, THEMES } from './room.js';
import { makeSurfaceMaterial, makeRoomUniforms, shared, MAX_TOUCHES } from './material.js';
import { VRMenu } from './vrMenu.js';
import { makeSimRoom } from './simRoom.js';

// ---------- 설정 ----------
const settings = { theme: 'overworld', blockSize: 0.25, includeGlobal: false, occlusion: false };
const SIZES = [{ v: 0.125, label: '12.5cm' }, { v: 0.25, label: '25cm' }, { v: 0.5, label: '50cm' }, { v: 1, label: '1m' }];
const TOUCH_DIST = 0.04;       // 손끝이 표면에서 이만큼 가까우면 '만짐'(m)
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
let rooms = [];             // 공간(바닥)별 { grid, uniforms, floor, ... }
let nearestRoom = () => null;
let surfaces = [];          // 그려진 표면들
let touches = [];           // 만진 지점(월드 좌표) + 시각. 공간마다 자기 안의 지점만 씁니다.
let inXR = false;

function rebuild() {
  for (const s of surfaces) { roomGroup.remove(s.mesh); s.geometry.dispose(); s.mesh.material.dispose(); }
  surfaces = [];
  const grouped = groupRooms(rawSurfaces);
  rooms = grouped.rooms;
  nearestRoom = grouped.nearestRoom;
  for (const room of rooms) {
    room.uniforms = makeRoomUniforms();
    room.uniforms.uGrid.value.copy(room.grid);
    room.uniforms.uGridInv.value.copy(room.gridInv);
    const built = buildSurfaces(room.surfaces, {
      includeGlobal: settings.includeGlobal,
      surfaceOffset: inXR && settings.occlusion ? OCCLUSION_OFFSET : 0,
    });
    for (const s of built) {
      const mat = makeSurfaceMaterial(recipeFor(settings.theme, s.label), atlas, room.uniforms, { behind: s.label === 'global mesh' });
      const mesh = new THREE.Mesh(s.geometry, mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(s.matrix);
      mesh.updateMatrixWorld(true);
      if (mat.transparent) mesh.renderOrder = 1;
      s.mesh = mesh;
      s.inv = s.matrix.clone().invert();
      roomGroup.add(mesh);
      surfaces.push(s);
    }
  }
  syncTouches();
  ui.count.textContent = String(surfaces.length);
  ui.rooms.textContent = String(rooms.length);
}

// 한 번 만지면 모든 공간(방, 거실…)이 그 지점에서부터 전부 바뀝니다.
function syncTouches() {
  const list = touches.slice(-MAX_TOUCHES);
  for (const room of rooms) {
    list.forEach((t, i) => room.uniforms.uTouch.value[i].set(t.x, t.y, t.z, t.t));
    room.uniforms.uTouchN.value = list.length;
  }
}

// ---------- 소리 ----------
let audio = null;
function ensureAudio() {
  if (!audio) { try { audio = new AudioContext(); } catch { /* 소리 없이 진행 */ } }
}
function shimmer() {
  if (!audio) return;
  const t = audio.currentTime;
  // 낮게 깔리는 '쉬익' 소리: 걸러낸 잡음이 점점 높아지며 사라짐
  const len = 1.6, buf = audio.createBuffer(1, audio.sampleRate * len, audio.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = audio.createBufferSource(); src.buffer = buf;
  const bp = audio.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(250, t); bp.frequency.exponentialRampToValueAtTime(3000, t + len);
  const g = audio.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  src.connect(bp).connect(g).connect(audio.destination); src.start(t);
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
function tick() {
  if (!audio) return;
  const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = 1800;
  g.gain.setValueAtTime(0.08, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.06);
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
// 만진 자리의 짧은 섬광 (퍼지는 파면은 표면 셰이더가 그립니다)
const rings = [];
function ring(point, normal) {
  const r = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 1, 48),
    new THREE.MeshBasicMaterial({ color: 0xeaf7ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
  );
  r.position.copy(point).addScaledVector(normal, 0.008);
  r.lookAt(point.clone().add(normal));
  r.scale.setScalar(0.01);
  r.userData = { age: 0, life: 0.45 };
  scene.add(r);
  rings.push(r);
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
    r.scale.setScalar(0.01 + 0.18 * Math.sqrt(k));
    r.material.opacity = (1 - k) * (1 - k);
    if (k >= 1) { scene.remove(r); r.geometry.dispose(); r.material.dispose(); rings.splice(i, 1); }
  }
}

// ---------- 만지기 → 나노 확산 ----------
let firstTouchDone = false;
function touchAt(worldPoint, worldNormal, source, { quiet = false } = {}) {
  touches.push({ x: worldPoint.x, y: worldPoint.y, z: worldPoint.z, t: now() });
  if (touches.length > MAX_TOUCHES * 4) touches.shift();
  syncTouches();
  if (!quiet) {
    ring(worldPoint, worldNormal);
    sparks(worldPoint, worldNormal);
    shimmer();
    source?.gamepad?.hapticActuators?.[0]?.pulse?.(0.5, 60);
  }
  if (!firstTouchDone) { firstTouchDone = true; if (noticeKind === 'touch') hideNotice(); }
}

function hideAll() { touches = []; syncTouches(); }

// 모든 공간을 한 번에: 공간마다 바닥 가운데 위에서 시작
function showAll() {
  for (const room of rooms) {
    const p = new THREE.Vector3(0, 1.2, 0);
    if (room.floor) {
      const c = new THREE.Vector3();
      for (const q of room.floor.polygon) c.add(new THREE.Vector3(q.x, 0, q.z));
      p.copy(c.divideScalar(room.floor.polygon.length).applyMatrix4(room.floor.matrix)).y += 1.2;
    }
    touchAt(p, new THREE.Vector3(0, 1, 0), null, { quiet: true });
  }
  shimmer();
}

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
    if (tc.poke) menu.poke(tc.poke, p);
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

// ---------- 헤드셋 안 옵션 창 ----------
let session = null, rescanUsed = false;
const menu = new VRMenu({
  themes: Object.entries(THEMES).map(([id, t]) => ({ id, name: t.name })),
  sizes: SIZES,
  onAction: (id) => {
    tick();
    if (id === 'close') return menu.hide();
    if (id.startsWith('theme:')) { setTheme(id.slice(6)); }
    else if (id.startsWith('size:')) { setSize(parseFloat(id.slice(5))); }
    else if (id === 'showAll') showAll();
    else if (id === 'hideAll') hideAll();
    else if (id === 'visible') roomGroup.visible = !roomGroup.visible;
    else if (id === 'rescan') {
      if (session?.initiateRoomCapture && !rescanUsed) {
        rescanUsed = true;
        menu.hide();
        session.initiateRoomCapture().catch(() => {});
      }
    } else if (id === 'exit') { session?.end(); return; }
    menu.update(menuState());
  },
});
scene.add(menu.mesh);
const menuState = () => ({
  theme: settings.theme, size: settings.blockSize, visible: roomGroup.visible,
  canRescan: !!session?.initiateRoomCapture && !rescanUsed,
});
function toggleMenu() {
  if (menu.open) menu.hide();
  else menu.show(renderer.xr.getCamera(), menuState());
}

// 손 추적용: 왼손목 위의 작은 옵션 버튼 (오른손 검지로 톡)
function makeWristButton() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(255,255,255,0.92)'; x.beginPath(); x.arc(64, 64, 60, 0, Math.PI * 2); x.fill();
  x.strokeStyle = '#0a0a0a'; x.lineWidth = 8; x.lineCap = 'round';
  for (const y of [44, 64, 84]) { x.beginPath(); x.moveTo(40, y); x.lineTo(88, y); x.stroke(); }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.CircleGeometry(0.018, 32), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false }));
  m.renderOrder = 21;
  m.visible = false;
  return m;
}
const wristButton = makeWristButton();
scene.add(wristButton);
let wristContact = false;

// ---------- 컨트롤러 / 손 ----------
const ctrl = [];
for (const idx of [0, 1]) {
  const c = renderer.xr.getController(idx);
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 }),
  );
  line.scale.z = 3;
  c.add(line);
  const tmpM = new THREE.Matrix4();
  const aim = () => {
    tmpM.identity().extractRotation(c.matrixWorld);
    raycaster.set(new THREE.Vector3().setFromMatrixPosition(c.matrixWorld), new THREE.Vector3(0, 0, -1).applyMatrix4(tmpM));
    raycaster.far = 10;
  };
  c.addEventListener('selectstart', () => {
    aim();
    const m = menu.raycast(raycaster);
    if (m) { menu.press(m.button); return; }
    pointAt(raycaster.intersectObjects(roomGroup.children, false)[0], c.userData.source);
  });
  c.addEventListener('connected', (e) => {
    c.userData.source = e.data;
    c.userData.hand = !!e.data.hand;
    c.userData.handedness = e.data.handedness;
    line.visible = !e.data.hand;
  });
  c.addEventListener('disconnected', () => { c.userData.source = null; c.userData.hand = false; });
  scene.add(c);
  ctrl.push({ c, line, aim });

  const grip = renderer.xr.getControllerGrip(idx);
  const tip = new THREE.Object3D();
  tip.position.set(0, -0.02, -0.06);
  grip.add(tip);
  scene.add(grip);
  touchers.push({ get: () => (c.userData.source && !c.userData.hand ? tip : null), source: () => c.userData.source, last: -9 });

  const hand = renderer.xr.getHand(idx);
  scene.add(hand);
  c.userData.handObj = hand;
  touchers.push({ get: () => (c.userData.hand ? hand.joints?.['index-finger-tip'] || null : null), source: () => null, last: -9, poke: 'hand' + idx });
}

// 레이가 옵션 창을 가리키면 강조 + 레이 길이 맞추기
function updatePointers() {
  let hover = null;
  for (const { c, line, aim } of ctrl) {
    if (!c.userData.source) continue;
    aim();
    const m = menu.raycast(raycaster);
    if (m) { hover = m.button?.id || hover; line.scale.z = m.hit.distance; } else line.scale.z = 3;
  }
  if (menu.open) menu.setHover(hover);
}

// 왼손목 버튼 위치 갱신 + 오른손 검지로 누르기
function updateWrist(xrCam) {
  const left = ctrl.find(({ c }) => c.userData.hand && c.userData.handedness === 'left')?.c;
  const right = ctrl.find(({ c }) => c.userData.hand && c.userData.handedness === 'right')?.c;
  const wrist = left?.userData.handObj.joints?.wrist;
  if (!wrist || !wrist.visible) { wristButton.visible = false; return; }
  wrist.getWorldPosition(wristButton.position);
  wristButton.position.y += 0.05;
  wristButton.lookAt(xrCam.position);
  wristButton.visible = true;
  const tip = right?.userData.handObj.joints?.['index-finger-tip'];
  if (!tip || !tip.visible) return;
  const d = tip.getWorldPosition(new THREE.Vector3()).distanceTo(wristButton.position);
  const touching = d < 0.022;
  if (touching && !wristContact) { tick(); toggleMenu(); }
  wristContact = touching;
}

// A/X 버튼: 옵션 열기·닫기, B/Y 버튼: 테마 켜기/끄기
const prevButtons = new Map();
function pollGamepads() {
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp || src.hand) continue;
    const prev = prevButtons.get(src) || [];
    const pressed = gp.buttons.map((b) => b.pressed);
    if (pressed[4] && !prev[4]) { tick(); toggleMenu(); }
    if (pressed[5] && !prev[5]) { roomGroup.visible = !roomGroup.visible; menu.update(menuState()); }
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
  ctx.fillStyle = '#0a0a0a'; ctx.font = '600 40px Pretendard, sans-serif'; ctx.textAlign = 'center';
  text.split('\n').forEach((l, i, a) => ctx.fillText(l, c.width / 2, c.height / 2 + (i - (a.length - 1) / 2) * 58 + 14));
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
// 다른 공간으로 걸어가 퀘스트가 그 공간 데이터를 주면, 그 공간도 자동으로 추가돼요.
let lastSig = '', lastBuild = 0, xrStart = 0, roomNoticeShown = false, touchNoticeShown = false;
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
  rebuild();
  console.log('[questmr] 공간', rooms.length, '개 /', out.map((s) => s.kind + ':' + s.label).join(', '));
  if (noticeKind === 'room') hideNotice();
  if (!touchNoticeShown && !firstTouchDone) {
    touchNoticeShown = true;
    showNotice('벽, 바닥, 물건을 손으로 만져 보세요.\n옵션은 A·X 버튼 또는 왼손목 버튼이에요.', 'touch');
  }
}

// ---------- 루프 ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop((t, frame) => {
  const dt = Math.min(clock.getDelta(), 0.05);
  shared.uTime.value = now();
  if (frame) {
    readRoom(frame, renderer.xr.getReferenceSpace());
    pollGamepads();
    pollTouch();
    updatePointers();
    updateWrist(renderer.xr.getCamera());
    // 방 스캔 화면을 자동으로 띄우지 않아요. 데이터가 없으면 안내만 합니다.
    if (!rawSurfaces.length && performance.now() - xrStart > 6000 && !roomNoticeShown) {
      roomNoticeShown = true;
      showNotice('이 공간의 방 정보가 없어요.\n옵션 > 방 다시 스캔하기, 또는 퀘스트 설정에서 공간 설정을 해 주세요.', 'room');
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

// ---------- UI (PC/브라우저 패널) ----------
const $ = (id) => document.getElementById(id);
const ui = {
  enter: $('enter'), status: $('status'), theme: $('theme'), size: $('size'), global: $('global'), occl: $('occlusion'),
  pack: $('pack'), packStatus: $('packStatus'), resetPack: $('resetPack'), count: $('count'), rooms: $('rooms'),
  hide: $('hideAll'), showAll: $('showAll'), panel: $('panel'), toggle: $('toggle'),
};

const segSync = new Map();
function segmented(group, value, onPick) {
  const sync = (v) => group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  segSync.set(group, sync);
  sync(value);
  group.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    onPick(b.dataset.v);
  });
}
function setTheme(v) { settings.theme = v; segSync.get(ui.theme)(v); rebuild(); }
function setSize(v) { settings.blockSize = v; shared.uBS.value = v; segSync.get(ui.size)(String(v)); }

for (const [id, t] of Object.entries(THEMES)) {
  const b = document.createElement('button');
  b.dataset.v = id;
  b.textContent = t.name;
  ui.theme.appendChild(b);
}
segmented(ui.theme, settings.theme, setTheme);
segmented(ui.size, String(settings.blockSize), (v) => setSize(parseFloat(v)));
shared.uBS.value = settings.blockSize;
ui.global.checked = settings.includeGlobal;
ui.global.onchange = () => { settings.includeGlobal = ui.global.checked; rebuild(); };
ui.occl.checked = settings.occlusion;
ui.occl.onchange = () => { settings.occlusion = ui.occl.checked; };
ui.hide.onclick = hideAll;
ui.showAll.onclick = () => { ensureAudio(); showAll(); };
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
    session = await navigator.xr.requestSession('immersive-ar', init);
    renderer.xr.setReferenceSpaceType('local-floor');
    await renderer.xr.setSession(session);
    inXR = true;
    rescanUsed = false;
    scene.background = null;
    rawSurfaces = []; touches = []; rebuild();
    lastSig = ''; xrStart = performance.now(); roomNoticeShown = false; touchNoticeShown = false; firstTouchDone = false;
    document.body.classList.add('in-xr');
    session.addEventListener('end', () => {
      inXR = false;
      session = null;
      menu.hide();
      hideNotice();
      wristButton.visible = false;
      document.body.classList.remove('in-xr');
      scene.background = SKY;
      roomGroup.visible = true;
      rawSurfaces = makeSimRoom(); touches = [];
      rebuild();
      demoTouch();
    });
  } catch (err) {
    console.error(err);
    ui.status.textContent = '혼합현실을 시작하지 못했어요: ' + (err.message || err);
  }
}

// 미리보기에서는 첫 번째 방 바닥을 한 번 만진 것처럼 보여줍니다.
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

// 개발 확인용
window.__qmr = { camera, controls, scene, menu, showAll, rooms: () => rooms, touchAt, THREE };

rebuild();
demoTouch();
