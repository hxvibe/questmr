// 16x16 픽셀 블록 텍스처.
// 기본값은 코드로 그린 텍스처이고, 사용자가 자기 마인크래프트 리소스팩(.zip)이나
// 게임 .jar 파일을 불러오면 그 안의 원본 텍스처로 바뀝니다.
import * as THREE from 'three';

const S = 16;

function mkRng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function hashStr(str) {
  let h = 2166136261;
  for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

function make(name, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  const r = mkRng(hashStr(name));
  const set = (x, y, col, a = 255) => {
    if (x < 0 || y < 0 || x >= S || y >= S) return;
    const o = (y * S + x) * 4;
    img.data[o] = clamp(col[0]); img.data[o + 1] = clamp(col[1]); img.data[o + 2] = clamp(col[2]); img.data[o + 3] = a;
  };
  const jit = (c, a) => { const k = (r() - 0.5) * 2 * a; return [c[0] + k, c[1] + k, c[2] + k]; };
  const fill = (base, a) => { for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) set(x, y, jit(base, a)); };
  const specks = (n, col, a = 8) => { for (let i = 0; i < n; i++) set((r() * S) | 0, (r() * S) | 0, jit(col, a)); };
  draw({ set, r, jit, fill, specks });
  ctx.putImageData(img, 0, 0);
  return c;
}

const PLANK = [162, 130, 78];
function drawPlanks({ set, r, jit }) {
  const seams = [3, 11, 7, 14];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const row = (y / 4) | 0;
    let c = jit(PLANK, 7);
    if (y % 4 === 3) c = jit([118, 92, 54], 5);
    else if (x === seams[row]) c = jit([128, 100, 60], 5);
    else if (r() < 0.12) c = jit([146, 116, 68], 5);
    set(x, y, c);
  }
}
function drawDirt(t) {
  t.fill([134, 96, 67], 16);
  t.specks(16, [100, 70, 48]);
  t.specks(10, [162, 122, 88]);
}

const GEN = {
  dirt: drawDirt,
  grass_block_top: (t) => { t.fill([104, 160, 58], 18); t.specks(22, [78, 128, 40]); t.specks(12, [132, 186, 76]); },
  grass_block_side: (t) => {
    drawDirt(t);
    for (let x = 0; x < S; x++) {
      const d = 3 + ((t.r() * 3) | 0) + (t.r() < 0.15 ? 2 : 0);
      for (let y = 0; y < d; y++) t.set(x, y, t.jit(y === d - 1 ? [86, 138, 46] : [104, 160, 58], 14));
    }
  },
  stone: (t) => {
    t.fill([126, 126, 126], 12);
    for (let i = 0; i < 12; i++) {
      const x = (t.r() * S) | 0, y = (t.r() * S) | 0, len = 2 + ((t.r() * 3) | 0);
      const col = i % 2 ? [104, 104, 104] : [146, 146, 146];
      for (let k = 0; k < len; k++) t.set(x + k, y, t.jit(col, 5));
    }
  },
  cobblestone: (t) => {
    const pts = Array.from({ length: 9 }, () => [t.r() * S, t.r() * S, 100 + t.r() * 55]);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      let d1 = 1e9, d2 = 1e9, best = null;
      for (const p of pts) {
        let dx = Math.abs(x + 0.5 - p[0]); dx = Math.min(dx, S - dx);
        let dy = Math.abs(y + 0.5 - p[1]); dy = Math.min(dy, S - dy);
        const d = Math.hypot(dx, dy);
        if (d < d1) { d2 = d1; d1 = d; best = p; } else if (d < d2) d2 = d;
      }
      if (d2 - d1 < 1.1) t.set(x, y, t.jit([66, 66, 66], 8));
      else t.set(x, y, t.jit([best[2], best[2], best[2]], 9));
    }
  },
  stone_bricks: (t) => {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const row = (y / 4) | 0, off = (row % 2) * 4;
      let c = t.jit([122, 122, 122], 8);
      if (y % 4 === 3 || (x + off) % 8 === 7) c = t.jit([84, 84, 84], 5);
      else if (y % 4 === 0) c = t.jit([142, 142, 142], 5);
      t.set(x, y, c);
    }
  },
  bricks: (t) => {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const row = (y / 4) | 0, off = (row % 2) * 4;
      let c = t.jit([150, 72, 58], 12);
      if (y % 4 === 3 || (x + off) % 8 === 7) c = t.jit([178, 170, 160], 8);
      t.set(x, y, c);
    }
  },
  oak_planks: drawPlanks,
  oak_log: (t) => {
    for (let x = 0; x < S; x++) {
      const dark = x % 4 === 0 || t.r() < 0.12;
      for (let y = 0; y < S; y++) t.set(x, y, t.jit(dark ? [78, 60, 36] : [106, 83, 50], 9));
    }
  },
  oak_log_top: (t) => {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      let c = (Math.floor(d) % 2) ? [150, 118, 70] : [178, 144, 90];
      if (d >= 7) c = [100, 78, 47];
      t.set(x, y, t.jit(c, 6));
    }
  },
  glass: (t) => {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const edge = x === 0 || y === 0 || x === S - 1 || y === S - 1;
      const shine = (x - y === 3 && x > 3 && x < 9) || (x - y === 5 && x > 7 && x < 12);
      if (edge) t.set(x, y, [214, 236, 242], 255);
      else if (shine) t.set(x, y, [240, 250, 255], 200);
      else t.set(x, y, [200, 230, 240], 22);
    }
  },
  bookshelf: (t) => {
    drawPlanks(t);
    const colors = [[150, 40, 40], [40, 70, 140], [50, 110, 50], [120, 90, 40], [110, 40, 110], [170, 140, 60]];
    for (const [y0, y1] of [[2, 6], [9, 13]]) {
      for (let y = y0; y <= y1; y++) for (let x = 1; x < S - 1; x++) t.set(x, y, [58, 44, 28]);
      let x = 1;
      while (x < S - 1) {
        const w = 1 + ((t.r() * 2.5) | 0), top = y0 + ((t.r() * 2) | 0);
        const c = colors[(t.r() * colors.length) | 0];
        for (let i = 0; i < w && x + i < S - 1; i++) for (let y = top; y <= y1; y++) t.set(x + i, y, t.jit(c, i === 0 ? 0 : 10));
        x += w + (t.r() < 0.2 ? 1 : 0);
      }
    }
  },
  red_wool: (t) => { t.fill([160, 38, 38], 10); t.specks(40, [130, 28, 28], 6); t.specks(20, [182, 54, 54], 6); },
  oak_leaves: (t) => {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      if (t.r() < 0.18) t.set(x, y, [0, 0, 0], 0);
      else t.set(x, y, t.jit([62, 124, 42], 24));
    }
  },
  obsidian: (t) => { t.fill([20, 16, 32], 5); t.specks(22, [44, 32, 66], 6); t.specks(10, [70, 46, 104], 8); },
  glowstone: (t) => {
    t.fill([196, 150, 72], 24);
    t.specks(30, [255, 232, 150], 10);
    t.specks(18, [138, 100, 52], 8);
  },
  crafting_table_top: (t) => {
    drawPlanks(t);
    for (let i = 0; i < S; i++) for (const k of [0, 15]) { t.set(i, k, [96, 72, 42]); t.set(k, i, [96, 72, 42]); }
    for (let i = 2; i < 14; i++) for (const k of [5, 10]) { t.set(i, k, [110, 84, 50]); t.set(k, i, [110, 84, 50]); }
  },
  crafting_table_front: (t) => {
    drawPlanks(t);
    for (let x = 0; x < S; x++) for (let y = 0; y < 3; y++) t.set(x, y, t.jit([112, 86, 52], 6));
    for (let y = 5; y < 12; y++) { t.set(4, y, [150, 150, 150]); t.set(5, y, [130, 130, 130]); }
    for (let x = 3; x < 7; x++) t.set(x, 12, [90, 66, 38]);
    for (let y = 5; y < 13; y++) t.set(11, y, [96, 70, 40]);
    for (let x = 9; x < 14; x++) { t.set(x, 5, [140, 140, 140]); t.set(x, 6, [120, 120, 120]); }
  },
};

export const TEX_NAMES = Object.keys(GEN);

// 옛날 버전(1.12 이하) 리소스팩 파일 이름
const ALIASES = {
  grass_block_top: ['grass_top'],
  grass_block_side: ['grass_side'],
  oak_planks: ['planks_oak'],
  oak_log: ['log_oak'],
  oak_log_top: ['log_oak_top'],
  stone_bricks: ['stonebrick'],
  bricks: ['brick'],
  red_wool: ['wool_colored_red'],
  oak_leaves: ['leaves_oak'],
};

// faces: [+x, -x, +y(위), -y(아래), +z, -z]
export const BLOCKS = {
  grass:          { top: 'grass_block_top', side: 'grass_block_side', bottom: 'dirt', tintTop: 0x7cbd6b },
  dirt:           { all: 'dirt' },
  stone:          { all: 'stone' },
  cobblestone:    { all: 'cobblestone' },
  stone_bricks:   { all: 'stone_bricks' },
  bricks:         { all: 'bricks' },
  oak_planks:     { all: 'oak_planks' },
  oak_log:        { top: 'oak_log_top', side: 'oak_log', bottom: 'oak_log_top' },
  glass:          { all: 'glass', transparent: true },
  bookshelf:      { top: 'oak_planks', side: 'bookshelf', bottom: 'oak_planks' },
  red_wool:       { all: 'red_wool' },
  oak_leaves:     { all: 'oak_leaves', tintAll: 0x59ae30, cutout: true },
  obsidian:       { all: 'obsidian' },
  glowstone:      { all: 'glowstone' },
  crafting_table: { top: 'crafting_table_top', side: 'crafting_table_front', bottom: 'oak_planks' },
};

export const BLOCK_LABELS = {
  grass: '잔디', dirt: '흙', stone: '돌', cobblestone: '조약돌', stone_bricks: '석재 벽돌',
  bricks: '벽돌', oak_planks: '참나무 판자', oak_log: '참나무 원목', glass: '유리',
  bookshelf: '책장', red_wool: '빨간 양털', oak_leaves: '참나무 잎', obsidian: '흑요석',
  glowstone: '발광석', crafting_table: '작업대',
};

function toTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function proceduralCanvases() {
  const out = {};
  for (const n of TEX_NAMES) out[n] = make(n, GEN[n]);
  return out;
}

// canvases: 이름 -> canvas, fromPack: 리소스팩에서 온 이름 집합(회색 텍스처에 색 입히기용)
export function buildMaterials(canvases, fromPack = new Set()) {
  const tex = {};
  for (const n of TEX_NAMES) tex[n] = toTexture(canvases[n]);
  const mats = {};
  for (const [id, b] of Object.entries(BLOCKS)) {
    const mk = (name, tint) => new THREE.MeshBasicMaterial({
      map: tex[name],
      vertexColors: true,
      color: tint && fromPack.has(name) ? tint : 0xffffff,
      transparent: !!b.transparent,
      depthWrite: !b.transparent,
      alphaTest: b.cutout ? 0.5 : 0,
      side: b.cutout ? THREE.DoubleSide : THREE.FrontSide,
    });
    const side = mk(b.all || b.side, b.tintAll);
    const top = b.all ? side : mk(b.top, b.tintTop);
    const bottom = b.all ? side : mk(b.bottom);
    mats[id] = [side, side, top, bottom, side, side];
  }
  return mats;
}

// 사용자의 리소스팩 .zip 또는 마인크래프트 .jar(역시 zip)에서 블록 텍스처를 찾습니다.
export async function loadPack(file) {
  const zip = await window.JSZip.loadAsync(file);
  const paths = Object.keys(zip.files);
  const found = {};
  for (const name of TEX_NAMES) {
    const cands = [name, ...(ALIASES[name] || [])];
    const re = new RegExp(`textures/blocks?/(${cands.join('|')})\\.png$`);
    const path = paths.find((p) => re.test(p));
    if (!path) continue;
    const blob = await zip.file(path).async('blob');
    const bmp = await createImageBitmap(blob);
    const w = bmp.width;
    const c = document.createElement('canvas');
    c.width = c.height = w; // 애니메이션 텍스처(세로 띠)는 첫 프레임만 사용
    c.getContext('2d').drawImage(bmp, 0, 0, w, w, 0, 0, w, w);
    found[name] = c;
  }
  return found;
}
