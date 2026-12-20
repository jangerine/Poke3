// 도트(픽셀) 배경: 작은 캔버스에 풍경을 그려서 크게 늘려요 (부드럽게 번지지 않게).
// 포켓몬은 그리지 않아요. 사용자가 넣은 도트 사진(친구)만 풍경 위에 세워요.

const SCENES = {
  // 하늘 위/아래, 먼 산, 가까운 언덕, 풀, 풀 그림자, 구름, 별 여부
  day:    { sky: ['#5fa8ff', '#bfe6ff'], far: '#7fa8d8', hill: '#4fb860', grass: '#3f9f4a', dark: '#2e7a38', flower: ['#ffe066', '#ff8fb8', '#ffffff'], cloud: '#ffffff', stars: false, sun: '#fff3a0' },
  sunset: { sky: ['#4a3a8f', '#ff9f6b'], far: '#7a4f8f', hill: '#5a7a4a', grass: '#4a6a3a', dark: '#36522c', flower: ['#ffd166', '#ff7aa2', '#ffe8d0'], cloud: '#ffc8b0', stars: false, sun: '#ffd27a' },
  night:  { sky: ['#0b1236', '#2a2f6b'], far: '#2b3366', hill: '#24473f', grass: '#1f3d34', dark: '#162c26', flower: ['#9fe8ff', '#d9a8ff', '#ffffff'], cloud: '#5a6094', stars: true, sun: '#f4f1c8' },
  forest: { sky: ['#3f7f6f', '#a8e0c0'], far: '#3f6f5a', hill: '#2f7a45', grass: '#2a6a3a', dark: '#1d4d2a', flower: ['#fff28a', '#ffffff', '#ff9fd0'], cloud: '#e8fff0', stars: false, sun: '#fffbd0' },
};
export const SCENE_NAMES = { auto: '곡마다 자동', day: '맑은 낮', sunset: '노을', night: '밤', forest: '숲' };

function rnd(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 100000) / 100000; }; }

export class PixelScene {
  constructor() { this.cache = null; this.key = ''; this.small = null; }
  sceneFor(name, hue) {
    if (name && SCENES[name]) return name;
    const order = ['day', 'sunset', 'night', 'forest'];
    return order[Math.floor(((hue ?? 200) % 360) / 90)] || 'day';
  }
  // 정지된 부분(하늘, 산, 언덕, 풀)을 한 번만 그려 둬요
  _build(w, h, sc, seed) {
    const c = (typeof OffscreenCanvas !== 'undefined') ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = c.getContext('2d');
    const S = SCENES[sc];
    const r = rnd(seed);
    // 하늘: 몇 단계 띠로 (도트 느낌)
    const bands = 8;
    const mix = (a, b, t) => { const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16); const ch = (s) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t); return `rgb(${ch(16)},${ch(8)},${ch(0)})`; };
    for (let i = 0; i < bands; i++) { g.fillStyle = mix(S.sky[0], S.sky[1], i / (bands - 1)); g.fillRect(0, Math.floor(h * 0.62 * i / bands), w, Math.ceil(h * 0.62 / bands) + 1); }
    g.fillStyle = S.sky[1]; g.fillRect(0, Math.floor(h * 0.62), w, h);
    // 해나 달
    const sx = Math.floor(w * (0.15 + r() * 0.7)), sy = Math.floor(h * 0.14), sr = Math.max(3, Math.floor(Math.min(w, h) * 0.06));
    g.fillStyle = S.sun;
    for (let y = -sr; y <= sr; y++) { const dx = Math.floor(Math.sqrt(sr * sr - y * y)); g.fillRect(sx - dx, sy + y, dx * 2 + 1, 1); }
    // 먼 산 (계단 모양)
    g.fillStyle = S.far;
    let y0 = h * 0.5;
    for (let x = 0; x < w; x += 2) { y0 += (r() - 0.5) * 3; y0 = Math.max(h * 0.36, Math.min(h * 0.56, y0)); g.fillRect(x, Math.floor(y0), 2, h); }
    // 가까운 언덕
    g.fillStyle = S.hill;
    for (let x = 0; x < w; x++) { const yy = h * 0.62 + Math.sin(x / w * Math.PI * 2.3 + seed) * h * 0.04 + Math.sin(x / 7 + seed) * 1.2; g.fillRect(x, Math.floor(yy), 1, h); }
    // 풀밭
    const gy = Math.floor(h * 0.72);
    g.fillStyle = S.grass; g.fillRect(0, gy, w, h - gy);
    g.fillStyle = S.dark;
    for (let i = 0; i < w * 0.6; i++) { const x = Math.floor(r() * w), y = gy + 2 + Math.floor(r() * (h - gy)); g.fillRect(x, y, 2, 1); }
    // 꽃
    for (let i = 0; i < w * 0.08; i++) { g.fillStyle = S.flower[i % S.flower.length]; const x = Math.floor(r() * w), y = gy + 3 + Math.floor(r() * (h - gy - 4)); g.fillRect(x, y, 1, 1); }
    // 나무 몇 그루 (양쪽 끝)
    for (const tx of [Math.floor(w * 0.04), Math.floor(w * 0.93)]) {
      g.fillStyle = S.dark; g.fillRect(tx + 3, gy - 6, 2, 7);
      g.fillStyle = S.hill;
      for (let yy = 0; yy < 10; yy++) { const half = Math.floor(Math.min(yy, 10 - yy) * 0.8) + 1; g.fillRect(tx + 4 - half, gy - 16 + yy, half * 2, 1); }
    }
    return { c, gy, seed };
  }
  // 매 프레임: 정지 그림 + 구름, 별, 풀 흔들림
  draw(g, W, H, now, { scene = 'auto', hue = 200, seed = 1, beat = 0 } = {}) {
    const sc = this.sceneFor(scene, hue);
    const w = W >= H ? 256 : 144;
    const h = Math.max(64, Math.round(w * H / W));
    const key = `${w}x${h}:${sc}:${seed}`;
    if (key !== this.key) {
      this.cache = this._build(w, h, sc, seed); this.key = key;
      this.small = (typeof OffscreenCanvas !== 'undefined') ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
      this.w = w; this.h = h; this.sc = sc;
    }
    const S = SCENES[sc];
    const sg = this.small.getContext('2d');
    sg.drawImage(this.cache.c, 0, 0);
    const r = rnd(seed * 7 + 3);
    // 별 (밤)
    if (S.stars) {
      for (let i = 0; i < 40; i++) {
        const x = Math.floor(r() * w), y = Math.floor(r() * h * 0.45);
        if ((Math.floor(now * 2 + i * 1.7) % 5) === 0) continue;
        sg.fillStyle = i % 7 === 0 ? '#ffe9a8' : '#ffffff'; sg.fillRect(x, y, 1, 1);
      }
    }
    // 구름 (천천히 흘러가요)
    sg.fillStyle = S.cloud;
    for (let i = 0; i < 5; i++) {
      const cw = 14 + Math.floor(r() * 16), cy = Math.floor(h * (0.08 + r() * 0.25));
      const speed = 2 + r() * 3;
      const x = Math.floor(((r() * w + now * speed) % (w + cw * 2)) - cw);
      sg.globalAlpha = S.stars ? 0.35 : 0.9;
      sg.fillRect(x, cy, cw, 3); sg.fillRect(x + 3, cy - 2, cw - 8, 2); sg.fillRect(x + 6, cy - 4, Math.max(3, cw - 14), 2);
    }
    sg.globalAlpha = 1;
    // 풀 흔들림 (박자에 맞춰 살짝)
    sg.fillStyle = S.dark;
    const gy = this.cache.gy;
    for (let x = 1; x < w; x += 5) {
      const sway = Math.round(Math.sin(now * 3 + x * 0.4) * 0.6 + beat * 0.8);
      sg.fillRect(x + sway, gy - 2, 1, 2); sg.fillRect(x + 2, gy - 1, 1, 1);
    }
    g.save();
    g.imageSmoothingEnabled = false;
    g.drawImage(this.small, 0, 0, w, h, 0, 0, W, H);
    g.restore();
    this.groundY = gy / h * H; // 화면에서 풀밭이 시작하는 높이
    this.px = W / w;           // 도트 한 칸의 화면 크기
  }
  // 친구(사용자가 넣은 도트 사진)를 풀밭 위에 세워요. 박자에 맞춰 통통, 천천히 왔다 갔다.
  drawFriends(g, W, H, now, imgs, { beat = 0, hop = 0, boardL = W * 0.3, boardR = W * 0.7 } = {}) {
    if (!imgs?.length) return;
    const px = this.px || 3, gy = this.groundY ?? H * 0.72;
    const n = Math.min(imgs.length, 6);
    // 레인 무대를 피해서 양옆에 나눠 세우기
    const slots = [];
    const left = Math.max(0, boardL), right = Math.min(W, boardR);
    // 무대 양옆 자리가 좁으면(세로 화면) 지평선을 따라 고르게 세워요
    const sideRoom = Math.min(left, W - right);
    const lineUp = sideRoom < W * 0.12;
    for (let i = 0; i < n; i++) {
      if (lineUp) { slots.push(W * (i + 0.5) / n); continue; }
      const side = i % 2 === 0 ? 'L' : 'R';
      const k = Math.floor(i / 2), m = side === 'L' ? Math.ceil(n / 2) : Math.floor(n / 2);
      const a = side === 'L' ? 0 : right, b = side === 'L' ? left : W;
      slots.push(a + (b - a) * (k + 0.5) / Math.max(1, m));
    }
    const perSide = lineUp ? n : Math.ceil(n / 2);
    const room = lineUp ? W / n : sideRoom / perSide;
    g.save();
    g.imageSmoothingEnabled = false;
    imgs.slice(0, n).forEach((img, i) => {
      if (!img || !img.width) return;
      // 도트 한 칸을 정수 배로 키워서 선명하게
      const target = Math.min(H * (lineUp ? 0.15 : 0.2), room * 0.9, lineUp ? W * 0.1 : Infinity);
      let sc = Math.max(1, Math.round(target / img.height));
      if (img.height > target * 1.5) sc = target / img.height;
      const dw = img.width * sc, dh = img.height * sc;
      const walk = Math.sin(now * 0.35 + i * 2.1) * W * 0.03;
      const facing = Math.cos(now * 0.35 + i * 2.1) >= 0 ? 1 : -1;
      const bob = Math.round((Math.abs(Math.sin((now + i * 0.13) * Math.PI * 1)) * 0.5 + beat * 1.2 + hop * 6) ) * px * 0.6;
      const cx = slots[i] + walk * (lineUp ? 0.3 : 1), by = lineUp ? gy + px * 2 : gy + (H - gy) * (0.25 + (i % 3) * 0.12);
      g.save();
      g.translate(Math.round(cx), Math.round(by - bob));
      g.scale(facing, 1);
      g.globalAlpha = 0.25; g.fillStyle = '#000'; g.fillRect(-dw * 0.35, bob - 2, dw * 0.7, Math.max(2, px));
      g.globalAlpha = 1;
      g.drawImage(img, -dw / 2, -dh, dw, dh);
      g.restore();
    });
    g.restore();
  }
}

// 사진을 도트 친구로 다듬기
// 1) 크게 키운 도트 그림이면 한 칸이 몇 픽셀인지 찾아서 원래 크기로 정확히 줄여요 (도트가 안 깨지게)
// 2) 배경이 투명하지 않으면 네 모서리의 색과 비슷한 바깥 부분을 지워요 (흰 배경, 단색 배경)
// 3) 빈 여백을 잘라내요
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
function pixelBlock(d, w, h) {
  // 가로줄과 세로줄 몇 개에서 같은 색이 이어지는 길이들의 최대공약수를 찾아요
  let g = 0;
  const same = (i, j) => Math.abs(d[i] - d[j]) + Math.abs(d[i + 1] - d[j + 1]) + Math.abs(d[i + 2] - d[j + 2]) + Math.abs(d[i + 3] - d[j + 3]) < 24;
  const rows = 24;
  for (let k = 1; k < rows; k++) {
    const y = Math.floor(h * k / rows);
    let run = 1;
    for (let x = 1; x < w; x++) {
      if (same((y * w + x) * 4, (y * w + x - 1) * 4)) run++;
      else { g = gcd(g, run); run = 1; if (g === 1) return 1; }
    }
    const xx = Math.floor(w * k / rows);
    run = 1;
    for (let y2 = 1; y2 < h; y2++) {
      if (same((y2 * w + xx) * 4, ((y2 - 1) * w + xx) * 4)) run++;
      else { g = gcd(g, run); run = 1; if (g === 1) return 1; }
    }
  }
  return g >= 2 && g <= 16 ? g : 1;
}
function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

export function makeSprite(img, maxSide = 160) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  // 원본 읽기 (너무 큰 사진은 먼저 적당히 줄여서)
  let sw = w, sh = h;
  if (Math.max(w, h) > 1024) { const k = Math.ceil(Math.max(w, h) / 1024); sw = Math.round(w / k); sh = Math.round(h / k); }
  const src = canvasOf(sw, sh), sg = src.getContext('2d');
  sg.imageSmoothingEnabled = false;
  sg.drawImage(img, 0, 0, sw, sh);
  let full;
  try { full = sg.getImageData(0, 0, sw, sh); } catch (e) { return src.toDataURL('image/png'); }
  // 한 칸 크기 찾기 → 그만큼 정확히 줄이기, 그래도 크면 더 줄이기
  const block = pixelBlock(full.data, sw, sh);
  let scale = block;
  if (Math.max(sw, sh) / scale > maxSide) scale = scale * Math.ceil(Math.max(sw, sh) / scale / maxSide);
  const cw = Math.max(1, Math.round(sw / scale)), ch = Math.max(1, Math.round(sh / scale));
  const c = canvasOf(cw, ch), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  // 칸 가운데 색을 골라 찍어서 경계가 섞이지 않게
  const data = g.createImageData(cw, ch), d = data.data, fd = full.data;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const sx = Math.min(sw - 1, Math.floor((x + 0.5) * scale)), sy = Math.min(sh - 1, Math.floor((y + 0.5) * scale));
    const si = (sy * sw + sx) * 4, di = (y * cw + x) * 4;
    d[di] = fd[si]; d[di + 1] = fd[si + 1]; d[di + 2] = fd[si + 2]; d[di + 3] = fd[si + 3];
  }
  let hasClear = false;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 16) { hasClear = true; break; }
  if (!hasClear) {
    // 네 모서리 색을 저마다 기준으로, 바깥에서 이어진 비슷한 색만 지워요 (그림 안쪽의 흰색은 그대로)
    const corners = [0, cw - 1, (ch - 1) * cw, ch * cw - 1];
    const refs = corners.map(q => [d[q * 4], d[q * 4 + 1], d[q * 4 + 2]]);
    const near = (q) => refs.some(r => Math.abs(d[q * 4] - r[0]) + Math.abs(d[q * 4 + 1] - r[1]) + Math.abs(d[q * 4 + 2] - r[2]) < 54);
    const seen = new Uint8Array(cw * ch);
    const stack = [...corners];
    // 가장자리 전체에서도 시작 (테두리에 닿은 배경 조각까지)
    for (let x = 0; x < cw; x++) stack.push(x, (ch - 1) * cw + x);
    for (let y = 0; y < ch; y++) stack.push(y * cw, y * cw + cw - 1);
    while (stack.length) {
      const q = stack.pop();
      if (q < 0 || q >= cw * ch || seen[q]) continue;
      seen[q] = 1;
      if (!near(q)) continue;
      d[q * 4 + 3] = 0;
      const x = q % cw;
      if (x > 0) stack.push(q - 1);
      if (x < cw - 1) stack.push(q + 1);
      stack.push(q - cw, q + cw);
    }
  }
  g.putImageData(data, 0, 0);
  // 빈 여백 잘라내기
  let x0 = cw, y0 = ch, x1 = -1, y1 = -1;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (d[(y * cw + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < x0) return c.toDataURL('image/png');
  const o = canvasOf(x1 - x0 + 1, y1 - y0 + 1);
  o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return o.toDataURL('image/png');
}
