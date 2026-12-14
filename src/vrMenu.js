// 헤드셋 안에서 여는 옵션 창. 흰 반투명 유리 카드 + 검은 글씨.
// 컨트롤러/손 레이로 가리키고 트리거·집기, 또는 손가락으로 직접 눌러서 씁니다.
import * as THREE from 'three';

const W = 1000, H = 1270;      // 캔버스 픽셀
const WIDTH_M = 0.46;          // 실제 크기(m)
const FONT = 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';

export class VRMenu {
  constructor({ themes, sizes, onAction }) {
    this.themes = themes;   // [{id, name}]
    this.sizes = sizes;     // [{v, label}]
    this.onAction = onAction;
    this.state = {};
    this.hover = null;
    this.buttons = [];
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(WIDTH_M, (WIDTH_M * H) / W),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false }),
    );
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
    this.pokeContact = new Map();
  }

  get open() { return this.mesh.visible; }

  show(xrCamera, state) {
    this.state = { ...state };
    this.draw();
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCamera.quaternion);
    dir.y = 0; dir.normalize();
    this.mesh.position.copy(xrCamera.position).addScaledVector(dir, 0.55);
    this.mesh.position.y -= 0.12;
    this.mesh.lookAt(xrCamera.position.x, this.mesh.position.y, xrCamera.position.z);
    this.mesh.visible = true;
  }
  hide() { this.mesh.visible = false; this.hover = null; }
  update(state) { this.state = { ...this.state, ...state }; if (this.open) this.draw(); }

  // ---------- 그리기 ----------
  layout() {
    const P = 56, b = [];
    let y = 178;
    b.push({ id: 'close', x: W - P - 88, y: 44, w: 88, h: 88, kind: 'icon', label: '×' });
    b.push({ section: '테마', y }); y += 52;
    const tw = (W - P * 2 - 8 * 3) / 2;
    this.themes.forEach((t, i) => b.push({ id: 'theme:' + t.id, x: P + 8 + (i % 2) * (tw + 8), y: y + 8 + Math.floor(i / 2) * 96, w: tw, h: 88, kind: 'seg', label: t.name, active: this.state.theme === t.id }));
    b.push({ group: true, x: P, y, w: W - P * 2, h: 8 + Math.ceil(this.themes.length / 2) * 96 }); y += 8 + Math.ceil(this.themes.length / 2) * 96 + 40;
    b.push({ section: '무늬 크기', y }); y += 52;
    const sw = (W - P * 2 - 8 * 2 - 8 * (this.sizes.length - 1)) / this.sizes.length;
    b.push({ group: true, x: P, y, w: W - P * 2, h: 104 });
    this.sizes.forEach((s, i) => b.push({ id: 'size:' + s.v, x: P + 8 + i * (sw + 8), y: y + 8, w: sw, h: 88, kind: 'seg', label: s.label, active: String(this.state.size) === String(s.v) }));
    y += 104 + 40;
    b.push({ section: '보기', y }); y += 52;
    const hw = (W - P * 2 - 16) / 2;
    b.push({ id: 'showAll', x: P, y, w: hw, h: 96, kind: 'btn', label: '전부 바꾸기' });
    b.push({ id: 'hideAll', x: P + hw + 16, y, w: hw, h: 96, kind: 'btn', label: '원래 방으로' });
    y += 112;
    b.push({ id: 'visible', x: P, y, w: W - P * 2, h: 96, kind: 'toggle', label: '테마 보이기', active: this.state.visible });
    y += 112;
    b.push({ id: 'rescan', x: P, y, w: W - P * 2, h: 96, kind: 'btn', label: this.state.canRescan ? '방 다시 스캔하기' : '방 스캔은 한 번만 할 수 있어요', disabled: !this.state.canRescan });
    y += 136;
    b.push({ id: 'exit', x: P, y, w: W - P * 2, h: 112, kind: 'primary', label: 'MR 나가기' });
    return b;
  }

  draw() {
    const c = this.ctx;
    c.clearRect(0, 0, W, H);
    // 유리 카드
    c.fillStyle = 'rgba(255,255,255,0.9)';
    round(c, 4, 4, W - 8, H - 8, 72); c.fill();
    c.strokeStyle = 'rgba(255,255,255,1)'; c.lineWidth = 4; c.stroke();
    c.textBaseline = 'middle';
    c.fillStyle = '#0a0a0a'; c.font = `700 56px ${FONT}`; c.textAlign = 'left';
    c.fillText('Quest MR', 56, 92);
    const titleW = c.measureText('Quest MR').width;
    c.fillStyle = '#6b6b6b'; c.font = `500 34px ${FONT}`;
    c.fillText('옵션', 56 + titleW + 18, 96);

    this.buttons = this.layout();
    for (const b of this.buttons) {
      if (b.section) {
        c.fillStyle = '#6b6b6b'; c.font = `600 30px ${FONT}`; c.textAlign = 'left';
        c.fillText(b.section, 60, b.y + 18);
        continue;
      }
      if (b.group) { c.fillStyle = 'rgba(0,0,0,0.05)'; round(c, b.x, b.y, b.w, b.h, 28); c.fill(); continue; }
      const hov = this.hover === b.id && !b.disabled;
      c.textAlign = 'center';
      if (b.kind === 'seg') {
        if (b.active) {
          c.save(); c.shadowColor = 'rgba(0,0,0,0.15)'; c.shadowBlur = 10; c.shadowOffsetY = 2;
          c.fillStyle = '#ffffff'; round(c, b.x, b.y, b.w, b.h, 22); c.fill(); c.restore();
        } else if (hov) { c.fillStyle = 'rgba(0,0,0,0.06)'; round(c, b.x, b.y, b.w, b.h, 22); c.fill(); }
        c.fillStyle = b.active ? '#0a0a0a' : '#3d3d3d'; c.font = `${b.active ? 700 : 500} 36px ${FONT}`;
        c.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 2);
      } else if (b.kind === 'btn') {
        c.fillStyle = b.disabled ? 'rgba(0,0,0,0.03)' : hov ? 'rgba(0,0,0,0.1)' : 'rgba(0,0,0,0.05)';
        round(c, b.x, b.y, b.w, b.h, 28); c.fill();
        c.fillStyle = b.disabled ? '#9a9a9a' : '#0a0a0a'; c.font = `600 36px ${FONT}`;
        c.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 2);
      } else if (b.kind === 'toggle') {
        c.fillStyle = hov ? 'rgba(0,0,0,0.1)' : 'rgba(0,0,0,0.05)';
        round(c, b.x, b.y, b.w, b.h, 28); c.fill();
        c.textAlign = 'left'; c.fillStyle = '#0a0a0a'; c.font = `600 36px ${FONT}`;
        c.fillText(b.label, b.x + 36, b.y + b.h / 2 + 2);
        const sx = b.x + b.w - 36 - 104, sy = b.y + (b.h - 60) / 2;
        c.fillStyle = b.active ? '#0a0a0a' : 'rgba(0,0,0,0.15)'; round(c, sx, sy, 104, 60, 30); c.fill();
        c.fillStyle = '#ffffff'; c.beginPath(); c.arc(b.active ? sx + 74 : sx + 30, sy + 30, 24, 0, Math.PI * 2); c.fill();
      } else if (b.kind === 'primary') {
        c.fillStyle = hov ? '#2a2a2a' : '#0a0a0a'; round(c, b.x, b.y, b.w, b.h, b.h / 2); c.fill();
        c.fillStyle = '#ffffff'; c.font = `600 38px ${FONT}`;
        c.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 2);
      } else if (b.kind === 'icon') {
        c.fillStyle = hov ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.06)';
        c.beginPath(); c.arc(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#0a0a0a'; c.lineWidth = 6; c.lineCap = 'round';
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2, r = 16;
        c.beginPath(); c.moveTo(cx - r, cy - r); c.lineTo(cx + r, cy + r); c.moveTo(cx + r, cy - r); c.lineTo(cx - r, cy + r); c.stroke();
      }
    }
    this.texture.needsUpdate = true;
  }

  // ---------- 입력 ----------
  buttonAtUV(uv) {
    const x = uv.x * W, y = (1 - uv.y) * H;
    return this.buttons.find((b) => b.id && !b.disabled && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
  }
  setHover(id) { if (id !== this.hover) { this.hover = id; this.draw(); } }
  press(b) { if (b) this.onAction(b.id); }

  // 레이가 창에 닿았으면 그 버튼을 돌려줍니다.
  raycast(raycaster) {
    if (!this.open) return null;
    const hit = raycaster.intersectObject(this.mesh, false)[0];
    return hit ? { hit, button: this.buttonAtUV(hit.uv) } : null;
  }

  // 손가락으로 직접 누르기
  poke(key, worldPos) {
    if (!this.open) return;
    const l = this.mesh.worldToLocal(worldPos.clone());
    const h = (WIDTH_M * H) / W;
    const inside = Math.abs(l.z) < 0.015 && Math.abs(l.x) < WIDTH_M / 2 && Math.abs(l.y) < h / 2;
    const was = this.pokeContact.get(key);
    this.pokeContact.set(key, inside);
    if (inside && !was) this.press(this.buttonAtUV(new THREE.Vector2(l.x / WIDTH_M + 0.5, l.y / h + 0.5)));
  }
}

function round(c, x, y, w, h, r) {
  c.beginPath(); c.roundRect(x, y, w, h, r);
}
