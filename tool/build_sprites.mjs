// 도트 폴더의 PNG를 게임에 넣을 파트너 목록(js/builtin-partners.js)으로 만들어요.
// 사용 (게임 폴더에서): npm i @napi-rs/canvas 한 다음 node tools/build_sprites.mjs <도트 폴더> .
import { createCanvas, loadImage } from '@napi-rs/canvas';
import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
globalThis.document = { createElement: () => createCanvas(1, 1) };
const [dir = '../pokemon-rhythm-sprites', game = '.'] = process.argv.slice(2);
const { makeSprite } = await import(pathToFileURL(path.resolve(game, 'js/pixelbg.js')).href);
const starsFile = path.join(dir, 'stars.json');
const stars = fs.existsSync(starsFile) ? JSON.parse(fs.readFileSync(starsFile, 'utf8')) : {};
const files = fs.readdirSync(dir).filter(f => /\.(png|gif|webp|jpe?g)$/i.test(f)).sort((a, b) => a.localeCompare(b, 'ko'));
// 도트 한 칸이 정수 픽셀이 아닐 때(크기를 바꾼 그림)도 칸 가운데 색을 정확히 집어요
function period(e) {
  const tot = e.reduce((a, v) => a + v, 0) || 1; let res = [];
  for (let p = 2.5; p <= 20; p += 0.01) {
    let cs = 0, sn = 0;
    for (let i = 0; i < e.length; i++) { const t = 2 * Math.PI * i / p; cs += e[i] * Math.cos(t); sn += e[i] * Math.sin(t); }
    res.push({ p, s: Math.hypot(cs, sn) / tot, ph: Math.atan2(sn, cs) });
  }
  const max = Math.max(...res.map(r => r.s));
  // 같은 점수면 가장 큰 칸(기본 주기)을 골라요
  const good = res.filter(r => r.s >= max * 0.97);
  return good[good.length - 1];
}
async function toGrid(img) {
  const W = img.width, H = img.height, c = createCanvas(W, H), g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, W, H).data;
  const diff = (i, j) => Math.abs(d[i] - d[j]) + Math.abs(d[i + 1] - d[j + 1]) + Math.abs(d[i + 2] - d[j + 2]) + Math.abs(d[i + 3] - d[j + 3]);
  const ex = new Float64Array(W), ey = new Float64Array(H);
  for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) ex[x] += diff((y * W + x) * 4, (y * W + x - 1) * 4);
  for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) ey[y] += diff((y * W + x) * 4, ((y - 1) * W + x) * 4);
  const px = period(ex), py = period(ey);
  if (!px || !py || px.s < 0.5 || py.s < 0.5 || px.p < 2.6 || py.p < 2.6) return img;
  const starts = (P, n) => { let b = (P.ph / (2 * Math.PI)) * P.p; b = ((b % P.p) + P.p) % P.p; const a = []; for (let k = b - P.p; k < n; k += P.p) { const cc = k + P.p / 2; if (cc >= 0 && cc < n) a.push(Math.floor(cc)); } return a; };
  const xs = starts(px, W), ys = starts(py, H);
  const o = createCanvas(xs.length, ys.length), og = o.getContext('2d'), od = og.createImageData(xs.length, ys.length);
  ys.forEach((sy, j) => xs.forEach((sx, i) => { const si = (sy * W + sx) * 4, di = (j * xs.length + i) * 4; for (let k = 0; k < 4; k++) od.data[di + k] = d[si + k]; }));
  og.putImageData(od, 0, 0);
  return await loadImage(o.toBuffer('image/png'));
}
const out = [];
for (const f of files) {
  const name = f.replace(/\.[^.]+$/, '').normalize('NFC');
  const img0 = await loadImage(fs.readFileSync(path.join(dir, f)));
  const img = await toGrid(img0);
  const url = makeSprite(img);
  const o = await loadImage(Buffer.from(url.split(',')[1], 'base64'));
  const s = stars[name] || {};
  out.push({ id: 'b-' + name, name, star: s.star || 1, owned: !!s.owned, ...(s.skill ? { skill: s.skill } : {}), url });
  console.log(name.padEnd(8), `${img.width}x${img.height} -> ${o.width}x${o.height}`, 'star', s.star || 1, s.owned ? 'owned' : '', (url.length / 1024).toFixed(1) + 'KB');
}
const js = `// 자동으로 만든 파일이에요. 직접 고치지 말고 tools/build_sprites.mjs 를 다시 돌려 주세요.\n// 사용자가 자기 영상용으로 만든 도트 그림 ${out.length}장 (파일 이름 = 파트너 이름)\nexport const BUILTIN_PARTNERS = ${JSON.stringify(out, null, 0).replace(/},{/g, '},\n{')};\n`;
fs.writeFileSync(path.join(game, 'js/builtin-partners.js'), js);
console.log('wrote', out.length, 'partners,', (js.length / 1024).toFixed(0), 'KB');
