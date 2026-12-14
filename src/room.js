// 퀘스트가 준 방 정보(평면 + 메쉬)로 실제 방 모양 그대로의 표면을 만들고,
// 테마에 따라 블록 무늬를 입힙니다. 블록을 덧대지 않고 방 표면 자체를 바꿉니다.
//
// surfaces 형식:
//   { kind: 'plane', label, matrix: Matrix4, polygon: [{x,y,z}] }   // polygon은 평면 좌표계(y=0, y축이 법선)
//   { kind: 'mesh',  label, matrix: Matrix4, vertices: Float32Array, indices: Uint32Array }
import * as THREE from 'three';

// 기기마다 이름표가 조금씩 달라서 같은 뜻은 하나로 맞춥니다. (예: wall_face → wall)
const LABEL_ALIAS = { 'wall face': 'wall', 'door frame': 'door', 'window frame': 'window', 'wall art': 'wall art', 'sofa': 'couch' };
export function normLabel(l) {
  const k = String(l || 'other').toLowerCase().replace(/[_-]/g, ' ').replace(/\s+/g, ' ').trim();
  return LABEL_ALIAS[k] || k;
}

// 퀘스트는 방 전체를 덮는 스캔 메쉬를 이름표 없이(또는 'other'로) 줄 때가 있어요.
// 크거나 삼각형이 많은 메쉬는 '방 전체 스캔'으로 따로 분류합니다.
export function classifyMesh(s) {
  if (s.label === 'global mesh') return s.label;
  const V = s.vertices, I = s.indices;
  if (!V || !I) return s.label;
  if (I.length / 3 > 300) return 'global mesh';
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < V.length; i += 3) box.expandByPoint(v.set(V[i], V[i + 1], V[i + 2]).applyMatrix4(s.matrix));
  const size = box.getSize(v);
  if (Math.max(size.x, size.z) > 3 || size.y > 2.3 || size.x * size.z > 4) return 'global mesh';
  return s.label;
}

function polyArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
}
export function inPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

// 무늬 격자를 가장 큰 벽과 바닥에 맞춥니다. (벽돌 줄이 벽과 나란히, 첫 줄이 바닥에서 시작)
export function computeGridFrame(surfaces) {
  let floorY = 0;
  const floor = surfaces.find((s) => s.kind === 'plane' && s.label === 'floor');
  if (floor) floorY = floor.matrix.elements[13];
  let best = null, bestA = 0;
  for (const s of surfaces) {
    if (s.kind !== 'plane' || s.label !== 'wall') continue;
    const a = polyArea(s.polygon);
    if (a > bestA) { bestA = a; best = s; }
  }
  const origin = new THREE.Vector3(0, floorY, 0);
  const quat = new THREE.Quaternion();
  if (best) {
    const e = best.matrix.elements;
    if (Math.hypot(e[4], e[6]) > 0.3) {
      quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(e[4], e[6]));
      origin.set(e[12], floorY, e[14]);
    }
  }
  return new THREE.Matrix4().compose(origin, quat, new THREE.Vector3(1, 1, 1));
}

// ---------- 여러 공간(방) 나누기 ----------
// 바닥 하나 = 공간 하나. 벽·천장·가구는 가장 가까운 바닥의 공간에 넣습니다.
// 거실과 방처럼 공간이 둘 이상이어도 각자 무늬 격자와 확산을 따로 가집니다.

// 다각형까지의 수평 거리 (안쪽이면 0)
function polyDist(x, z, poly) {
  if (inPoly(x, z, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - (a.x + t * dx), z - (a.z + t * dz)));
  }
  return best;
}

function surfaceCenter(s) {
  if (s.kind === 'plane') {
    const c = new THREE.Vector3();
    for (const p of s.polygon) c.add(new THREE.Vector3(p.x, 0, p.z));
    return c.divideScalar(s.polygon.length).applyMatrix4(s.matrix);
  }
  const box = new THREE.Box3(), v = new THREE.Vector3(), V = s.vertices;
  for (let i = 0; i < V.length; i += 3) box.expandByPoint(v.set(V[i], V[i + 1], V[i + 2]));
  return box.getCenter(v).applyMatrix4(s.matrix);
}

// 퀘스트가 주는 벽 평면의 법선이 방 안쪽이 아니라 바깥을 볼 때가 있어요.
// 그러면 방 안에서 벽의 '뒷면'을 보게 되어 벽이 안 바뀐 것처럼 보이므로,
// 벽·바닥·천장·문·창문 평면은 모두 방 가운데를 보도록 방향(facing)을 정합니다.
const STRUCTURE = new Set(['floor', 'ceiling', 'wall', 'door', 'window', 'wall art', 'screen', 'other']);
function orientPlanes(room) {
  let center;
  if (room.floor) {
    center = surfaceCenter(room.floor);
    center.y += 1.2;
  } else {
    const box = new THREE.Box3();
    for (const s of room.surfaces) box.expandByPoint(surfaceCenter(s));
    center = box.getCenter(new THREE.Vector3());
  }
  const n = new THREE.Vector3();
  for (const s of room.surfaces) {
    if (s.kind !== 'plane' || !STRUCTURE.has(s.label)) continue;
    n.setFromMatrixColumn(s.matrix, 1);
    s.facing = n.dot(center.clone().sub(surfaceCenter(s))) >= 0 ? 1 : -1;
  }
}

export function groupRooms(surfaces) {
  const floors = surfaces.filter((s) => s.kind === 'plane' && s.label === 'floor' && s.polygon?.length >= 3);
  const rooms = floors.map((f, i) => ({ id: i, floor: f, floorInv: f.matrix.clone().invert(), surfaces: [] }));
  const nearestRoom = (worldPoint) => {
    let best = null, bestD = Infinity;
    for (const r of rooms) {
      const l = worldPoint.clone().applyMatrix4(r.floorInv);
      const d = polyDist(l.x, l.z, r.floor.polygon);
      if (d < bestD) { bestD = d; best = r; }
    }
    return best;
  };
  if (!rooms.length) {
    rooms.push({ id: 0, floor: null, surfaces: surfaces.slice() });
  } else {
    for (const s of surfaces) {
      if (s.kind === 'mesh' && classifyMesh(s) === 'global mesh') {
        // 방 전체 스캔은 공간을 가로지를 수 있어 첫 공간에 둡니다(격자만 빌려 씀).
        rooms[0].surfaces.push(s);
        continue;
      }
      nearestRoom(surfaceCenter(s)).surfaces.push(s);
    }
  }
  for (const r of rooms) {
    orientPlanes(r);
    r.grid = computeGridFrame(r.surfaces);
    r.gridInv = r.grid.clone().invert();
  }
  return { rooms, nearestRoom: rooms.length > 1 ? nearestRoom : () => rooms[0] };
}

// ---------- 테마 ----------
// 레시피: top(윗면) side(옆면) bottom(아랫면) 텍스처,
//   alt/altChance: 옆면에 섞을 다른 텍스처와 비율, base: 바닥 바로 위 첫 줄, beam: 4칸마다 들보
const R = (top, side = top, bottom = side, extra = {}) => ({ top, side, bottom, ...extra });

const COMMON = {
  window: R('glass', 'glass', 'glass', { transparent: true }),
  door: R('oak_planks'),
  table: R('crafting_table_top', 'crafting_table_front', 'oak_planks'),
  desk: R('crafting_table_top', 'crafting_table_front', 'oak_planks'),
  couch: R('red_wool'),
  bed: R('red_wool'),
  screen: R('obsidian'),
  storage: R('oak_planks', 'bookshelf', 'oak_planks'),
  shelf: R('oak_planks', 'bookshelf', 'oak_planks'),
  'wall art': R('oak_planks', 'bookshelf', 'oak_planks'),
  plant: R('oak_leaves', 'oak_leaves', 'oak_leaves', { cutout: true }),
  lamp: R('glowstone'),
  other: R('bricks'),
  'global mesh': R('grass_block_top', 'stone', 'stone', { alt: 'cobblestone', altChance: 0.3 }),
};
const CEILING = R('oak_planks', 'oak_planks', 'oak_planks', { beam: 'oak_log' });

export const THEMES = {
  overworld: {
    name: '오버월드',
    floor: R('grass_block_top', 'grass_block_side', 'dirt'),
    wall: R('stone', 'cobblestone', 'stone', { alt: 'stone', altChance: 0.35, base: 'stone_bricks' }),
    ceiling: CEILING,
  },
  castle: {
    name: '성',
    floor: R('stone_bricks'),
    wall: R('stone_bricks', 'stone_bricks', 'stone_bricks', { alt: 'cobblestone', altChance: 0.18 }),
    ceiling: CEILING,
  },
  cabin: {
    name: '오두막',
    floor: R('oak_planks'),
    wall: R('oak_log_top', 'oak_log', 'oak_log_top', { base: 'cobblestone' }),
    ceiling: CEILING,
  },
  brick: {
    name: '벽돌집',
    floor: R('oak_planks'),
    wall: R('bricks', 'bricks', 'bricks', { base: 'stone_bricks' }),
    ceiling: R('oak_planks'),
  },
};
export function recipeFor(theme, label) {
  const t = THEMES[theme] || THEMES.overworld;
  return t[label] || COMMON[label] || COMMON.other;
}

// ---------- 표면 모양 ----------
const LIFT = { door: 0.008, window: 0.008, screen: 0.008, 'wall art': 0.008 };

function planeGeometry(poly, facing = 1) {
  const contour = poly.map((p) => new THREE.Vector2(p.x, p.z));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const pos = new Float32Array(poly.length * 3);
  poly.forEach((p, i) => pos.set([p.x, 0, p.z], i * 3));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const idx = [];
  // 법선(+y)이 바깥을 보도록 감는 방향을 맞춥니다.
  for (const [a, b, c] of tris) idx.push(a, c, b);
  g.setIndex(idx);
  g.computeVertexNormals();
  // 법선이 facing 방향(+1이면 평면의 +y, -1이면 -y)을 보게 맞춥니다.
  if (Math.sign(g.attributes.normal.getY(0)) !== facing) { g.setIndex(idx.slice().reverse()); g.computeVertexNormals(); }
  return g;
}

function meshGeometry(V, I) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(V), 3));
  g.setIndex(Array.from(I));
  const flat = g.toNonIndexed(); // 모서리마다 면이 각지게
  flat.computeVertexNormals();
  g.dispose();
  return flat;
}

// 표면마다 { label, geometry, matrix, probe 정보 }를 만듭니다.
export function buildSurfaces(surfaces, opts) {
  const out = [];
  const furnitureLift = 0.006;
  for (const s of surfaces) {
    const label = s.kind === 'mesh' ? classifyMesh(s) : s.label;
    if (label === 'invisible wall face') continue;
    if (label === 'global mesh' && !opts.includeGlobal) continue;
    const matrix = s.matrix.clone();
    if (s.kind === 'plane') {
      if (!s.polygon || s.polygon.length < 3) continue;
      const lift = LIFT[label] ?? (['floor', 'ceiling', 'wall'].includes(label) ? 0 : furnitureLift);
      const pushIn = opts.surfaceOffset || 0;
      const facing = s.facing || 1;
      if (lift + pushIn) matrix.multiply(new THREE.Matrix4().makeTranslation(0, (lift + pushIn) * facing, 0));
      out.push({ kind: 'plane', label, geometry: planeGeometry(s.polygon, facing), matrix, polygon: s.polygon, facing });
    } else {
      if (!s.vertices || !s.indices) continue;
      const geometry = meshGeometry(s.vertices, s.indices);
      if (opts.surfaceOffset && label !== 'global mesh') {
        // 깊이 가림을 켰을 때, 실제 물건 표면과 겹쳐 깜빡이지 않게 살짝 키웁니다.
        geometry.computeBoundingBox();
        const c = geometry.boundingBox.getCenter(new THREE.Vector3());
        const sz = geometry.boundingBox.getSize(new THREE.Vector3());
        const k = (d) => (d + opts.surfaceOffset * 2) / Math.max(d, 1e-3);
        geometry.translate(-c.x, -c.y, -c.z).scale(k(sz.x), k(sz.y), k(sz.z)).translate(c.x, c.y, c.z);
      }
      geometry.computeBoundingBox();
      out.push({ kind: 'mesh', label, geometry, matrix, box: geometry.boundingBox.clone() });
    }
  }
  return out;
}
