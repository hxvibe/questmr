// 방 표면에 블록 무늬를 입히는 셰이더.
// - 격자 좌표계(가장 큰 벽에 맞춘 좌표)에서 한 칸(블록 크기)마다 텍스처 한 장을 반복합니다.
// - 면 방향에 따라 윗면/옆면/아랫면 텍스처를 고르고, 마인크래프트식 면 명암을 줍니다.
// - 같은 방에서 만진 지점(uTouch)에서 퍼지는 파동이 도착한 칸만 보이고, 도착할 때 나노 입자처럼 조립됩니다.
import * as THREE from 'three';

export const MAX_TOUCHES = 32;

// 공간(방)마다 따로 쓰는 값: 무늬 격자, 그 방에서 만진 지점들
export function makeRoomUniforms() {
  return {
    uGrid: { value: new THREE.Matrix4() },
    uGridInv: { value: new THREE.Matrix4() },
    uTouch: { value: Array.from({ length: MAX_TOUCHES }, () => new THREE.Vector4()) },
    uTouchN: { value: 0 },
  };
}

// 모든 표면 재질이 같이 쓰는 값 (한 번 바꾸면 전부 반영)
export const shared = {
  uTime: { value: 0 },
  uDur: { value: 1.1 },
  uSpeed: { value: 2.6 },   // 파동 속도(m/s)
  uBS: { value: 0.25 },
  uRevealAll: { value: 0 },
  uAtlas: { value: null },
  uAtlasGrid: { value: new THREE.Vector3(6, 3, 16) }, // cols, rows, 한 칸 픽셀 수
};

const vertexShader = /* glsl */ `
uniform mat4 uGridInv;
varying vec3 vGrid;
varying vec3 vN;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vGrid = (uGridInv * wp).xyz;
  vN = normalize(mat3(uGridInv) * mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const fragmentShader = /* glsl */ `
uniform sampler2D uAtlas;
uniform vec3 uAtlasGrid;
uniform float uBS, uTime, uDur, uSpeed, uRevealAll;
uniform mat4 uGrid;
uniform vec4 uTouch[${MAX_TOUCHES}];   // 월드 좌표 + 시각
uniform int uTouchN;
uniform vec4 uTiles;   // top, side, bottom, alt
uniform vec4 uTiles2;  // base, beam, altChance, cutout
uniform vec3 uTintTop, uTintSide;
uniform float uOpacity;
varying vec3 vGrid;
varying vec3 vN;

float hash31(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float hash21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec4 tileSample(float tile, vec2 f) {
  float inset = 0.5 / uAtlasGrid.z;
  f = clamp(f, inset, 1.0 - inset);
  float col = mod(tile, uAtlasGrid.x);
  float row = floor(tile / uAtlasGrid.x);
  vec2 uv = vec2((col + f.x) / uAtlasGrid.x, 1.0 - (row + 1.0 - f.y) / uAtlasGrid.y);
  return texture2D(uAtlas, uv);
}

void main() {
  vec3 n = normalize(vN);
  vec3 an = abs(n);
  vec3 p = vGrid - n * 0.003;          // 표면 살짝 안쪽 칸을 기준으로
  vec3 cell = floor(p / uBS);
  vec2 uv; float face; float shade;
  if (an.y >= an.x && an.y >= an.z) {
    uv = vec2(p.x, -p.z * sign(n.y)) / uBS;
    face = n.y > 0.0 ? 0.0 : 2.0;
    shade = n.y > 0.0 ? 1.0 : 0.5;
  } else if (an.x >= an.z) {
    uv = vec2(-p.z * sign(n.x), p.y) / uBS; face = 1.0; shade = 0.6;
  } else {
    uv = vec2(p.x * sign(n.z), p.y) / uBS; face = 1.0; shade = 0.8;
  }
  vec2 f = fract(uv);
  float h = hash31(cell);

  float tile; vec3 tint = vec3(1.0);
  if (face == 0.0) {
    tile = uTiles.x; tint = uTintTop;
    if (uTiles2.y >= 0.0 && mod(cell.x, 4.0) < 0.5) tile = uTiles2.y;
  } else if (face == 2.0) {
    tile = uTiles.z;
    if (uTiles2.y >= 0.0 && mod(cell.x, 4.0) < 0.5) tile = uTiles2.y;
  } else {
    tile = uTiles.y; tint = uTintSide;
    if (uTiles.w >= 0.0 && h < uTiles2.z) tile = uTiles.w;
    if (uTiles2.x >= 0.0 && cell.y > -0.5 && cell.y < 0.5) tile = uTiles2.x;
  }
  vec4 tex = tileSample(tile, f);
  if (uTiles2.w > 0.5 && tex.a < 0.5) discard;

  // 파동 도착 시각
  float rt = 1e9;
  vec3 cc = (uGrid * vec4((cell + 0.5) * uBS, 1.0)).xyz;
  for (int i = 0; i < ${MAX_TOUCHES}; i++) {
    if (i >= uTouchN) break;
    vec4 t = uTouch[i];
    rt = min(rt, t.w + distance(cc, t.xyz) / uSpeed + h * 0.22);
  }
  float rp = uRevealAll > 0.5 ? 1.0 : clamp((uTime - rt) / uDur, 0.0, 1.0);
  if (rp <= 0.0) discard;

  vec2 e2 = abs(f - 0.5) * 2.0;
  float edge = smoothstep(0.86, 0.97, max(e2.x, e2.y));
  float fillP = smoothstep(0.15, 0.85, rp);
  float glow = 1.0 - smoothstep(0.45, 1.0, rp);
  float px = hash21(floor(f * 16.0) + cell.xz * 17.0 + cell.y * 3.0);
  if (rp < 0.999 && px > fillP * 1.15 && edge < 0.5) discard;

  vec3 nanoCol = vec3(0.86, 0.95, 1.0);
  vec3 col = tex.rgb * tint * pow(shade, 2.2);
  float scan = step(0.9, fract(f.y * 8.0 - uTime * 3.0)) * glow * 0.5;
  col = mix(nanoCol * 0.35, col, smoothstep(0.2, 0.9, rp));
  col += nanoCol * (edge * glow * 1.8 + scan);
  float a = mix(1.0, tex.a, smoothstep(0.5, 1.0, rp)) * uOpacity;
  a = max(a, edge * glow);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// recipe(텍스처 이름) → 이 표면용 재질
export function makeSurfaceMaterial(recipe, atlas, roomUniforms, { behind = false } = {}) {
  const idx = (name) => (name ? atlas.index[name] : -1);
  const transparent = !!recipe.transparent;
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      ...shared,
      ...roomUniforms,
      uTiles: { value: new THREE.Vector4(idx(recipe.top), idx(recipe.side), idx(recipe.bottom), idx(recipe.alt)) },
      uTiles2: { value: new THREE.Vector4(idx(recipe.base), idx(recipe.beam), recipe.altChance || 0, recipe.cutout ? 1 : 0) },
      uTintTop: { value: atlas.tint(recipe.top) },
      uTintSide: { value: atlas.tint(recipe.side) },
      uOpacity: { value: transparent ? 0.85 : 1 },
    },
    transparent,
    depthWrite: !transparent,
    side: recipe.cutout ? THREE.DoubleSide : THREE.FrontSide,
    // 방 전체 스캔 표면은 벽·바닥 뒤로 살짝 밀어서 겹칠 때 벽·바닥이 이기게
    polygonOffset: behind,
    polygonOffsetFactor: behind ? 2 : 0,
    polygonOffsetUnits: behind ? 4 : 0,
  });
}
