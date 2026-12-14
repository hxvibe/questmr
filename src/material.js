// 방 표면에 블록 무늬를 입히는 셰이더.
// - 격자 좌표계(가장 큰 벽에 맞춘 좌표)에서 한 칸(블록 크기)마다 텍스처 한 장을 반복합니다.
// - 면 방향에 따라 윗면/옆면/아랫면 텍스처를 고르고, 마인크래프트식 면 명암을 줍니다.
// - 만진 지점에서 '파면'이 벽·바닥·천장·가구를 따라 이어서 퍼집니다:
//     파면 앞: 희미한 격자 미리보기 → 파면: 가늘고 밝은 에너지 선 + 부드러운 빛
//     → 파면 뒤: 어두운 나노 막 위에서 칸마다 테두리가 빛나며 픽셀이 조립 → 뒤로 잔물결
import * as THREE from 'three';

export const MAX_TOUCHES = 32;

// 공간(방)마다 따로 쓰는 값: 무늬 격자, 만진 지점들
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
  uDur: { value: 0.9 },     // 칸 하나가 조립되는 시간(초)
  uSpeed: { value: 2.0 },   // 파면 속도(m/s)
  uBS: { value: 0.25 },
  uAtlas: { value: null },
  uAtlasGrid: { value: new THREE.Vector3(6, 3, 16) }, // cols, rows, 한 칸 픽셀 수
};

const vertexShader = /* glsl */ `
uniform mat4 uGridInv;
varying vec3 vGrid;
varying vec3 vWorld;
varying vec3 vN;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vGrid = (uGridInv * wp).xyz;
  vN = normalize(mat3(uGridInv) * mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const fragmentShader = /* glsl */ `
uniform sampler2D uAtlas;
uniform vec3 uAtlasGrid;
uniform float uBS, uTime, uDur, uSpeed;
uniform mat4 uGrid;
uniform vec4 uTouch[${MAX_TOUCHES}];   // 월드 좌표 + 시각
uniform int uTouchN;
uniform vec4 uTiles;   // top, side, bottom, alt
uniform vec4 uTiles2;  // base, beam, altChance, cutout
uniform vec3 uTintTop, uTintSide;
uniform float uOpacity;
varying vec3 vGrid;
varying vec3 vWorld;
varying vec3 vN;

float hash31(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float hash21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z);
}

vec4 tileSample(float tile, vec2 f) {
  float inset = 0.5 / uAtlasGrid.z;
  f = clamp(f, inset, 1.0 - inset);
  float col = mod(tile, uAtlasGrid.x);
  float row = floor(tile / uAtlasGrid.x);
  vec2 uv = vec2((col + f.x) / uAtlasGrid.x, 1.0 - (row + 1.0 - f.y) / uAtlasGrid.y);
  return texture2D(uAtlas, uv);
}

void main() {
  // 양면으로 그리므로, 뒷면에서 보면 법선을 뒤집어 항상 보는 쪽이 '겉'이 되게
  vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 an = abs(n);
  vec3 p = vGrid - n * 0.003;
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

  // ---- 파면까지의 거리 (음수 = 이미 지나감) ----
  vec3 cc = (uGrid * vec4((cell + 0.5) * uBS, 1.0)).xyz;
  float phiF = 1e9, phiC = 1e9, since = 1e9;
  for (int i = 0; i < ${MAX_TOUCHES}; i++) {
    if (i >= uTouchN) break;
    vec4 t = uTouch[i];
    float r = max(uTime - t.w, 0.0) * uSpeed;
    phiF = min(phiF, distance(vWorld, t.xyz) - r);
    phiC = min(phiC, distance(cc, t.xyz) - r);
    since = min(since, uTime - t.w);
  }
  // 파면 가장자리를 살짝 일렁이게
  float wob = (noise3(vWorld * 6.0 + vec3(0.0, uTime * 1.5, 0.0)) - 0.5) * 0.06;
  float phi = phiF + wob;

  vec3 nano = vec3(0.80, 0.93, 1.0);
  vec2 e2 = abs(f - 0.5) * 2.0;
  float edgeD = max(e2.x, e2.y);
  float edge = smoothstep(0.88, 0.97, edgeD);

  // ---- 파면 앞: 아직 원래 방. 파면 바로 앞 40cm만 희미한 격자 미리보기 ----
  if (phi > 0.0) {
    float ahead = 1.0 - smoothstep(0.0, 0.4, phi);
    float a = edge * ahead * ahead * 0.55 + exp(-phi * phi / 0.0016) * 0.9;
    if (a < 0.01) discard;
    gl_FragColor = vec4(nano * (1.2 + exp(-phi * phi / 0.0016)), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  // ---- 파면 뒤 ----
  vec4 tex;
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
  tex = tileSample(tile, f);

  // 칸 조립 진행도: 파면이 칸 중심을 지난 뒤 시작 (칸마다 살짝 어긋나게)
  float cellAge = -phiC / uSpeed - h * 0.18;
  float rp = clamp(cellAge / uDur, 0.0, 1.0);

  float fillP = smoothstep(0.1, 0.9, rp);
  float glow = 1.0 - smoothstep(0.4, 1.0, rp);
  float px = hash21(floor(f * 16.0) + cell.xz * 17.0 + cell.y * 3.0);
  bool filled = rp >= 0.999 || px < fillP * 1.12;
  if (uTiles2.w > 0.5 && filled && tex.a < 0.5) discard;

  vec3 col = tex.rgb * tint * pow(shade, 2.2);
  float a;
  if (filled) {
    a = mix(1.0, tex.a, smoothstep(0.6, 1.0, rp)) * uOpacity;
    // 막 채워진 픽셀은 잠깐 하얗게 반짝
    col = mix(col, nano * 1.3, (1.0 - smoothstep(0.0, 0.2, fillP - px / 1.12)) * glow * 0.6);
  } else {
    // 아직 안 채워진 자리: 어두운 반투명 나노 막
    col = nano * 0.10;
    a = 0.45 * (1.0 - rp * 0.3);
  }
  // 칸 테두리 빛, 위로 흐르는 스캔선
  float scan = step(0.92, fract(f.y * 6.0 - uTime * 2.5)) * glow * 0.35;
  col += nano * (edge * glow * 1.0 + scan);
  a = max(a, edge * glow * 0.9);

  // 파면 자체: 가는 선 + 부드러운 빛
  float line = exp(-phi * phi / 0.0009);
  float halo = exp(-phi * phi / 0.03) * 0.5;
  col += nano * (line * 2.2 + halo);
  a = max(a, line);
  // 뒤로 따라오는 잔물결 (시간이 지나면 사라짐)
  float ripple = pow(0.5 + 0.5 * sin(phi * 18.0), 10.0) * exp(phi * 1.4) * exp(-since * 0.6) * 0.35;
  col += nano * ripple;

  if (a < 0.01) discard;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// recipe(텍스처 이름) → 이 표면용 재질
export function makeSurfaceMaterial(recipe, atlas, roomUniforms, { behind = false } = {}) {
  const idx = (name) => (name ? atlas.index[name] : -1);
  const glass = !!recipe.transparent;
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
      uOpacity: { value: glass ? 0.85 : 1 },
    },
    // 파면·나노 막이 반투명이라 모두 블렌딩. 다 바뀐 칸은 불투명(alpha 1)이라 그대로 보입니다.
    transparent: true,
    depthWrite: !glass,
    side: THREE.DoubleSide,
    // 방 전체 스캔 표면은 벽·바닥 뒤로 살짝 밀어서 겹칠 때 벽·바닥이 이기게
    polygonOffset: behind,
    polygonOffsetFactor: behind ? 2 : 0,
    polygonOffsetUnits: behind ? 4 : 0,
  });
}
