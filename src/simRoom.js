// 퀘스트가 아닌 환경(PC 브라우저)에서 보여줄 가상 방.
// 퀘스트가 주는 것과 같은 형식의 평면/메쉬 데이터를 만듭니다.
import * as THREE from 'three';
import { normLabel } from './room.js';

function plane(label, center, normal, w, h, roomMat) {
  const Y = normal.clone().normalize();
  const X = Math.abs(Y.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0).cross(Y).normalize();
  const Z = new THREE.Vector3().crossVectors(X, Y);
  const m = new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(center);
  return {
    kind: 'plane', label: normLabel(label),
    matrix: roomMat.clone().multiply(m),
    polygon: [
      { x: -w / 2, y: 0, z: -h / 2 }, { x: w / 2, y: 0, z: -h / 2 },
      { x: w / 2, y: 0, z: h / 2 }, { x: -w / 2, y: 0, z: h / 2 },
    ],
  };
}
function box(label, center, size, roomMat) {
  const g = new THREE.BoxGeometry(size[0], size[1], size[2]);
  return {
    kind: 'mesh', label: normLabel(label),
    matrix: roomMat.clone().multiply(new THREE.Matrix4().makeTranslation(center[0], center[1], center[2])),
    vertices: g.attributes.position.array,
    indices: g.index.array,
  };
}

export function makeSimRoom() {
  const W = 4.2, D = 3.4, H = 2.6;
  // 방을 살짝 돌려서 격자 정렬이 제대로 되는지 확인
  const R = new THREE.Matrix4().makeRotationY(0.35).setPosition(0.3, 0, -0.2);
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  // 두 번째 공간(거실): 첫 방 오른쪽 벽 너머
  const LW = 5, LD = 4;
  const L = R.clone().multiply(new THREE.Matrix4().makeTranslation(W / 2 + 0.15 + LW / 2, 0, 0.2));
  const living = [
    plane('floor', V(0, 0, 0), V(0, 1, 0), LW, LD, L),
    plane('ceiling', V(0, H, 0), V(0, 1, 0), LW, LD, L),
    // 거실 벽은 일부러 법선이 바깥을 보게 (실제 기기에서 그럴 수 있어서 보정이 되는지 확인용)
    plane('wall_face', V(0, H / 2, -LD / 2), V(0, 0, -1), LW, H, L),
    plane('wall_face', V(0, H / 2, LD / 2), V(0, 0, 1), LW, H, L),
    plane('wall', V(-LW / 2, H / 2, 0), V(-1, 0, 0), LD, H, L),
    plane('wall', V(LW / 2, H / 2, 0), V(1, 0, 0), LD, H, L),
    plane('window', V(0.5, 1.4, -LD / 2), V(0, 0, 1), 2.0, 1.3, L),
    plane('screen', V(LW / 2, 1.3, 0), V(-1, 0, 0), 1.6, 0.9, L),
    box('couch', [-1.4, 0.42, 0], [0.9, 0.85, 2.2], L),
    box('table', [0.2, 0.22, 0], [0.8, 0.45, 1.2], L),
    box('plant', [2.1, 0.6, -1.6], [0.5, 1.2, 0.5], L),
    box('storage', [2.2, 0.5, 1.5], [0.45, 1.0, 0.8], L),
  ];
  return [
    ...living,
    plane('floor', V(0, 0, 0), V(0, 1, 0), W, D, R),
    plane('ceiling', V(0, H, 0), V(0, -1, 0), W, D, R),
    plane('wall', V(0, H / 2, -D / 2), V(0, 0, 1), W, H, R),
    plane('wall', V(0, H / 2, D / 2), V(0, 0, -1), W, H, R),
    plane('wall', V(-W / 2, H / 2, 0), V(1, 0, 0), D, H, R),
    plane('wall', V(W / 2, H / 2, 0), V(-1, 0, 0), D, H, R),
    plane('window', V(W / 2, 1.45, 0.2), V(-1, 0, 0), 1.3, 1.0, R),
    plane('door', V(-1.2, 1.0, D / 2), V(0, 0, -1), 0.9, 2.0, R),
    plane('screen', V(0.4, 1.35, -D / 2), V(0, 0, 1), 1.1, 0.65, R),
    box('table', [0.4, 0.375, -1.25], [1.3, 0.75, 0.7], R),
    box('couch', [-1.3, 0.4, -1.15], [1.4, 0.8, 0.9], R),
    box('storage', [1.85, 0.9, -1.2], [0.4, 1.8, 0.8], R),
    box('plant', [-1.8, 0.55, 1.3], [0.45, 1.1, 0.45], R),
    box('lamp', [1.75, 0.8, 1.35], [0.3, 1.6, 0.3], R),
    box('bed', [0.6, 0.3, 0.9], [1.5, 0.6, 1.6], R),
  ];
}
