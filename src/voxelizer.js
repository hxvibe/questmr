// 방 스캔 정보(평면 + 메쉬)를 블록 격자로 바꿉니다.
// surfaces 형식:
//   { kind: 'plane', label, matrix: Matrix4, polygon: [{x,y,z}] }   // polygon은 평면 좌표계(y=0, y축이 법선)
//   { kind: 'mesh',  label, matrix: Matrix4, vertices: Float32Array, indices: Uint32Array }
import * as THREE from 'three';

export function normLabel(l) {
  return String(l || 'other').toLowerCase().replace(/_/g, ' ').trim();
}

const PRIO = {
  'global mesh': 0,
  floor: 1, ceiling: 1, wall: 1,
  door: 3, window: 3, 'wall art': 3, screen: 3,
};
const prioOf = (label) => (label in PRIO ? PRIO[label] : 2);

function polyArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
}
function inPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

// 퀘스트는 방 전체를 덮는 스캔 메쉬를 이름표 없이(또는 'other'로) 줄 때가 있어요.
// 그걸 가구로 착각해 속을 채우면 방 전체가 블록으로 꽉 막히므로,
// 크거나 삼각형이 많은 메쉬는 '방 전체 스캔'으로 따로 분류합니다.
export function classifyMesh(s) {
  if (s.label === 'global mesh') return s.label;
  const V = s.vertices, I = s.indices;
  if (!V || !I) return s.label;
  if (I.length / 3 > 300) return 'global mesh';
  const e = s.matrix.elements;
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < V.length; v += 3) {
    const x = V[v], y = V[v + 1], z = V[v + 2];
    const w = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
    for (let a = 0; a < 3; a++) { if (w[a] < min[a]) min[a] = w[a]; if (w[a] > max[a]) max[a] = w[a]; }
  }
  const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
  if (Math.max(sx, sz) > 3 || sy > 2.3 || sx * sz > 4) return 'global mesh';
  return s.label;
}

// 가장 큰 벽에 격자를 맞춰서 블록이 벽과 나란히 정렬되게 합니다.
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
    const nx = e[4], nz = e[6];
    if (Math.hypot(nx, nz) > 0.3) {
      quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(nx, nz));
      origin.set(e[12], floorY, e[14]);
    }
  }
  return { origin, quat };
}

function hash3(i, j, k) {
  let h = Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const FURNITURE = {
  window: 'glass', door: 'oak_planks', couch: 'red_wool', bed: 'red_wool',
  screen: 'obsidian', storage: 'bookshelf', shelf: 'bookshelf', 'wall art': 'bookshelf',
  plant: 'oak_leaves', lamp: 'glowstone', other: 'bricks',
};
function pickFurniture(v, above) {
  if (v.label === 'table' || v.label === 'desk') return above ? 'oak_planks' : 'crafting_table';
  if (v.label === 'global mesh') return v.j < 0 ? 'dirt' : 'stone';
  return FURNITURE[v.label] || 'bricks';
}
const beams = (v) => (((v.i % 4) + 4) % 4 === 0 ? 'oak_log' : 'oak_planks');

export const THEMES = {
  overworld: {
    name: '오버월드',
    pick(v, above, h) {
      if (v.label === 'floor') return above ? 'dirt' : 'grass';
      if (v.label === 'ceiling') return beams(v);
      if (v.label === 'wall') return v.j === 0 ? 'stone_bricks' : h < 0.35 ? 'stone' : 'cobblestone';
      return pickFurniture(v, above);
    },
  },
  castle: {
    name: '성',
    pick(v, above, h) {
      if (v.label === 'floor') return 'stone_bricks';
      if (v.label === 'ceiling') return beams(v);
      if (v.label === 'wall') return h < 0.2 ? 'cobblestone' : 'stone_bricks';
      return pickFurniture(v, above);
    },
  },
  cabin: {
    name: '오두막',
    pick(v, above) {
      if (v.label === 'floor') return 'oak_planks';
      if (v.label === 'ceiling') return beams(v);
      if (v.label === 'wall') return v.j === 0 ? 'cobblestone' : 'oak_log';
      return pickFurniture(v, above);
    },
  },
  brick: {
    name: '벽돌집',
    pick(v, above) {
      if (v.label === 'floor') return 'oak_planks';
      if (v.label === 'ceiling') return 'oak_planks';
      if (v.label === 'wall') return v.j === 0 ? 'stone_bricks' : 'bricks';
      return pickFurniture(v, above);
    },
  },
};

const MAX_VOXELS = 60000;

export function buildVoxels(surfaces, frame, opts) {
  const bs = opts.blockSize;
  const step = bs * 0.5;
  const inv = frame.quat.clone().invert();
  const map = new Map();
  const tmp = new THREE.Vector3();

  const toIdx = (p) => {
    tmp.copy(p).sub(frame.origin).applyQuaternion(inv);
    return [Math.floor(tmp.x / bs), Math.floor(tmp.y / bs), Math.floor(tmp.z / bs)];
  };
  const add = (p, label, prio) => { const [i, j, k] = toIdx(p); addIdx(i, j, k, label, prio); };
  const addIdx = (i, j, k, label, prio) => {
    const key = i + ',' + j + ',' + k;
    const cur = map.get(key);
    if (!cur) { if (map.size < MAX_VOXELS) map.set(key, { i, j, k, label, prio }); }
    else if (cur.prio < prio) { cur.label = label; cur.prio = prio; }
  };

  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();

  for (const s of surfaces) {
    const label = s.kind === 'mesh' ? classifyMesh(s) : s.label;
    if (label === 'invisible wall face') continue;
    if (label === 'global mesh' && !opts.includeGlobal) continue;
    const prio = prioOf(label);

    if (s.kind === 'plane') {
      const poly = s.polygon;
      if (!poly || poly.length < 3) continue;
      n.setFromMatrixColumn(s.matrix, 1).normalize();
      let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
      for (const q of poly) { minx = Math.min(minx, q.x); maxx = Math.max(maxx, q.x); minz = Math.min(minz, q.z); maxz = Math.max(maxz, q.z); }
      for (let x = minx + step / 2; x < maxx; x += step) {
        for (let z = minz + step / 2; z < maxz; z += step) {
          if (!inPoly(x, z, poly)) continue;
          p.set(x, 0, z).applyMatrix4(s.matrix).addScaledVector(n, -bs * 0.5);
          add(p, label, prio);
        }
      }
    } else if (s.kind === 'mesh') {
      const V = s.vertices, I = s.indices;
      if (!V || !I) continue;
      // 가구는 겉면을 찍은 뒤 세로 기둥마다 아래~위를 채워서 속이 꽉 찬 블록으로 만듭니다.
      const solid = label !== 'global mesh';
      const cols = new Map();
      const get = (idx, out) => out.set(V[idx * 3], V[idx * 3 + 1], V[idx * 3 + 2]).applyMatrix4(s.matrix);
      for (let t = 0; t + 2 < I.length; t += 3) {
        get(I[t], a); get(I[t + 1], b); get(I[t + 2], c);
        ab.subVectors(b, a); ac.subVectors(c, a);
        n.crossVectors(ab, ac);
        if (n.lengthSq() < 1e-12) continue;
        n.normalize();
        const maxEdge = Math.max(ab.length(), ac.length(), b.distanceTo(c));
        const steps = Math.max(1, Math.ceil(maxEdge / step));
        for (let u = 0; u <= steps; u++) {
          for (let w = 0; w <= steps - u; w++) {
            p.copy(a).addScaledVector(ab, u / steps).addScaledVector(ac, w / steps).addScaledVector(n, solid ? -0.02 : -bs * 0.5);
            if (!solid) { add(p, label, prio); continue; }
            const [i, j, k] = toIdx(p);
            const ck = i + ',' + k;
            const col = cols.get(ck);
            if (!col) cols.set(ck, [i, k, j, j]);
            else { if (j < col[2]) col[2] = j; if (j > col[3]) col[3] = j; }
          }
        }
      }
      for (const [i, k, j0, j1] of cols.values()) for (let j = j0; j <= j1; j++) addIdx(i, j, k, label, prio);
    }
  }

  const theme = THEMES[opts.theme] || THEMES.overworld;
  const out = new Map();
  for (const [key, v] of map) {
    const above = map.has(v.i + ',' + (v.j + 1) + ',' + v.k);
    out.set(key, { i: v.i, j: v.j, k: v.k, block: theme.pick(v, above, hash3(v.i, v.j, v.k)) });
  }
  return out;
}
