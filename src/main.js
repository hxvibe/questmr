import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BLOCKS, BLOCK_LABELS, proceduralCanvases, buildMaterials, loadPack } from './textures.js';
import { buildVoxels, computeGridFrame, normLabel, THEMES } from './voxelizer.js';
import { makeSimRoom } from './simRoom.js';

// ---------- 설정 ----------
const settings = { theme: 'overworld', blockSize: 0.25, includeGlobal: false };
const PLACEABLE = Object.keys(BLOCKS);
let selected = 'oak_planks';

// ---------- 렌더러 / 장면 ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const SKY = new THREE.Color(0x8fb8ff);
scene.background = SKY;
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.02, 100);
camera.position.set(1.2, 1.6, 1.0);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(-0.2, 0.9, -0.6);
controls.enableDamping = true;
controls.update();

const world = new THREE.Group();
scene.add(world);

// ---------- 재질 ----------
let canvases = proceduralCanvases();
let materials = buildMaterials(canvases);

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
let inXR = false;

function rebuild() {
  if (!gridFrame && surfaces.length) gridFrame = computeGridFrame(surfaces);
  if (!gridFrame) return;
  world.position.copy(gridFrame.origin);
  world.quaternion.copy(gridFrame.quat);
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
  for (const c of [...world.children]) { world.remove(c); c.dispose?.(); }
  const groups = {};
  for (const [key, v] of current) (groups[v.block] ||= []).push([key, v]);
  const bs = settings.blockSize;
  let total = 0;
  for (const [block, list] of Object.entries(groups)) {
    const mesh = new THREE.InstancedMesh(geom, materials[block], list.length);
    mesh.userData.keys = list.map((e) => e[0]);
    mesh.userData.block = block;
    list.forEach(([, v], idx) => mesh.setMatrixAt(idx, _m.makeTranslation((v.i + 0.5) * bs, (v.j + 0.5) * bs, (v.k + 0.5) * bs)));
    if (BLOCKS[block].transparent) mesh.renderOrder = 1;
    mesh.frustumCulled = false;
    world.add(mesh);
    total += list.length;
  }
  ui.count.textContent = total.toLocaleString();
}

// ---------- 부수기 / 놓기 ----------
const raycaster = new THREE.Raycaster();
let audio = null;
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

const particles = [];
const PGEO_SCALE = 0.14;
function burst(point, block) {
  for (let n = 0; n < 10; n++) {
    const m = new THREE.Mesh(geom, materials[block]);
    m.scale.setScalar(PGEO_SCALE * (0.6 + Math.random() * 0.6));
    m.position.copy(point);
    m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 1.6, Math.random() * 1.8, (Math.random() - 0.5) * 1.6);
    m.userData.life = 0.6 + Math.random() * 0.3;
    scene.add(m);
    particles.push(m);
  }
}
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.userData.life -= dt;
    p.userData.v.y -= 6 * dt;
    p.position.addScaledVector(p.userData.v, dt);
    p.scale.multiplyScalar(1 - dt * 1.5);
    if (p.userData.life <= 0) { scene.remove(p); particles.splice(i, 1); }
  }
}

function act(hit, mode) {
  if (!hit) return;
  const keys = hit.object.userData.keys;
  const key = keys[hit.instanceId];
  const v = current.get(key);
  if (!v) return;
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
    current.set(nk, { i, j, k, block: selected });
    crunch(1600);
  }
  renderVoxels();
}

function castFrom(origin, dir) {
  raycaster.set(origin, dir);
  raycaster.far = 8;
  return raycaster.intersectObjects(world.children, false)[0];
}

// PC 미리보기: 클릭 = 부수기, 오른쪽 클릭 = 놓기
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

// ---------- 컨트롤러 ----------
const controllers = [0, 1].map((idx) => {
  const c = renderer.xr.getController(idx);
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }),
  );
  line.scale.z = 3;
  c.add(line);
  const held = new THREE.Mesh(geom, materials[selected]);
  held.scale.setScalar(0.06 / settings.blockSize);
  held.position.set(0, -0.04, -0.1);
  held.rotation.set(0.5, 0.7, 0);
  c.add(held);
  c.userData.held = held;
  c.userData.line = line;
  const tmpM = new THREE.Matrix4();
  const cast = () => {
    tmpM.identity().extractRotation(c.matrixWorld);
    const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
    const d = new THREE.Vector3(0, 0, -1).applyMatrix4(tmpM);
    return castFrom(o, d);
  };
  c.addEventListener('selectstart', () => act(cast(), 'break'));
  c.addEventListener('squeezestart', () => act(cast(), 'place'));
  c.addEventListener('connected', (e) => { c.userData.hand = !!e.data.hand; line.visible = !e.data.hand; held.visible = !e.data.hand; });
  scene.add(c);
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

// A/X 버튼: 놓을 블록 바꾸기, B/Y 버튼: 블록 테마 켜기/끄기(실제 방과 비교)
const prevButtons = new Map();
function pollGamepads(session) {
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp) continue;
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
let notice = null;
function showNotice(text) {
  hideNotice();
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 300;
  const ctx = c.getContext('2d');
  // 흰 반투명 유리 카드 + 검은 글씨
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.beginPath(); ctx.roundRect(6, 6, c.width - 12, c.height - 12, 56); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,1)'; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = '#0a0a0a'; ctx.font = '600 42px Pretendard, sans-serif'; ctx.textAlign = 'center';
  text.split('\n').forEach((l, i, a) => ctx.fillText(l, c.width / 2, c.height / 2 + (i - (a.length - 1) / 2) * 62 + 14));
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  notice = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.3), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  const xrCam = renderer.xr.getCamera();
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCam.quaternion); dir.y = 0; dir.normalize();
  notice.position.copy(xrCam.position).addScaledVector(dir, 1.2);
  notice.lookAt(xrCam.position);
  scene.add(notice);
}
function hideNotice() { if (notice) { scene.remove(notice); notice = null; } }

// ---------- XR 방 데이터 읽기 ----------
let lastSig = '', lastBuild = 0, xrStart = 0, askedCapture = false, noticeShown = false;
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
  rebuild();
  if (noticeShown) { hideNotice(); noticeShown = false; }
}

// ---------- 루프 ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop((t, frame) => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (frame) {
    const session = renderer.xr.getSession();
    const ref = renderer.xr.getReferenceSpace();
    readRoom(frame, ref);
    pollGamepads(session);
    const since = performance.now() - xrStart;
    if (!surfaces.length && since > 2500 && !askedCapture && session.initiateRoomCapture) {
      askedCapture = true;
      session.initiateRoomCapture().catch(() => {});
    }
    if (!surfaces.length && since > 4000 && !noticeShown) {
      noticeShown = true;
      showNotice('방 정보를 아직 못 받았어요.\n퀘스트 설정 > 물리적 공간 > 공간 설정을 먼저 해 주세요.');
    }
  } else {
    controls.update();
  }
  updateParticles(dt);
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
  selected: $('selected'), reset: $('reset'), panel: $('panel'), toggle: $('toggle'),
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
  refreshHeld();
  rebuild();
});
ui.global.checked = settings.includeGlobal;
ui.global.onchange = () => { settings.includeGlobal = ui.global.checked; rebuild(); };
ui.reset.onclick = () => { edits.clear(); rebuild(); };
ui.toggle.onclick = () => {
  const collapsed = ui.panel.classList.toggle('collapsed');
  ui.toggle.setAttribute('aria-expanded', String(!collapsed));
  ui.toggle.setAttribute('aria-label', collapsed ? '패널 펼치기' : '패널 접기');
};

function applyCanvases(next, fromPack) {
  canvases = next;
  materials = buildMaterials(canvases, fromPack);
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

function ensureAudio() {
  if (!audio) { try { audio = new AudioContext(); } catch { /* 소리 없이 진행 */ } }
}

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
    surfaces = []; gridFrame = null; edits.clear(); current = new Map(); renderVoxels();
    lastSig = ''; xrStart = performance.now(); askedCapture = false; noticeShown = false;
    document.body.classList.add('in-xr');
    session.addEventListener('end', () => {
      inXR = false;
      hideNotice();
      document.body.classList.remove('in-xr');
      scene.background = SKY;
      world.visible = true;
      surfaces = makeSimRoom(); gridFrame = null; edits.clear();
      rebuild();
    });
  } catch (err) {
    console.error(err);
    ui.status.textContent = '혼합현실을 시작하지 못했어요: ' + (err.message || err);
  }
}

(async () => {
  const ok = navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  if (ok) {
    ui.enter.disabled = false;
    $('statusRow').classList.add('ready');
    ui.status.textContent = '준비됐어요. 버튼을 누르면 내 방이 블록으로 변해요.';
    ui.enter.onclick = enterXR;
  } else {
    ui.status.textContent = '지금은 가상 방 미리보기예요. 퀘스트 3 브라우저에서 열면 내 방이 바뀌어요.';
  }
})();

refreshHeld();
rebuild();
