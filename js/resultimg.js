// 결과 사진 그리기 (1080 × 1080)
export function drawResult(cv, { song, res, rank, d, level, img, head = 'sans-serif', tags = '', dt = new Date() }) {
  const W = 1080, H = 1080;
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const hue = song.hue ?? 220;
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, `hsl(${hue},55%,22%)`); bg.addColorStop(1, `hsl(${(hue + 60) % 360},55%,10%)`);
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const jx = 80, jy = 90, js = 300;
  g.save(); g.beginPath(); g.roundRect ? g.roundRect(jx, jy, js, js, 28) : g.rect(jx, jy, js, js); g.clip();
  if (img) {
    const sc = Math.max(js / img.width, js / img.height);
    g.drawImage(img, jx + (js - img.width * sc) / 2, jy + (js - img.height * sc) / 2, img.width * sc, img.height * sc);
  } else {
    const jg = g.createLinearGradient(jx, jy, jx + js, jy + js);
    jg.addColorStop(0, `hsl(${hue},80%,58%)`); jg.addColorStop(1, `hsl(${(hue + 60) % 360},75%,38%)`);
    g.fillStyle = jg; g.fillRect(jx, jy, js, js);
    g.fillStyle = 'rgba(255,255,255,0.85)'; g.font = `150px ${head}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('♪', jx + js / 2, jy + js / 2);
  }
  g.restore();
  const fit = (text, max, size) => { let sz = size; do { g.font = `${sz}px ${head}`; sz -= 2; } while (g.measureText(text).width > max && sz > 20); };
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillStyle = '#fff'; fit(song.title, W - 460, 64); g.fillText(song.title, 420, 170);
  g.fillStyle = 'rgba(255,255,255,0.7)'; fit(song.artist || '', W - 460, 34); g.fillText(song.artist || '', 420, 220);
  g.fillStyle = d.color; g.font = `44px ${head}`; g.fillText(`${d.name}${level != null ? ' ' + level : ''}`, 420, 300);
  g.fillStyle = 'rgba(255,255,255,0.55)'; g.font = `28px ${head}`;
  if (tags) g.fillText(tags, 420, 350);
  // 랭크와 점수
  g.textAlign = 'center';
  g.font = `220px ${head}`;
  const rg = g.createLinearGradient(0, 470, 0, 680);
  rg.addColorStop(0, '#fff'); rg.addColorStop(1, rank === 'F' ? '#ff6b7d' : '#ffd84a');
  g.fillStyle = rg; g.fillText(rank, W / 2, 660);
  g.fillStyle = '#fff'; g.font = `96px ${head}`; g.fillText(res.score.toLocaleString(), W / 2, 780);
  if (res.ap || res.fc) {
    g.font = `46px ${head}`; g.fillStyle = res.ap ? '#ffe066' : '#ff9de0';
    g.fillText(res.ap ? 'ALL PERFECT' : 'FULL COMBO', W / 2, 850);
  }
  const c = res.counts;
  const cols = [['PERFECT', c.perfect, '#ffe680'], ['GREAT', c.great, '#ff8ad8'], ['GOOD', c.good, '#7fd0ff'], ['BAD', c.bad, '#b6a6ff'], ['MISS', c.miss, '#aab']];
  cols.forEach(([k, v, col], i) => {
    const x = 150 + i * 195;
    g.fillStyle = col; g.font = `28px ${head}`; g.fillText(k, x, 930);
    g.fillStyle = '#fff'; g.font = `44px ${head}`; g.fillText(String(v), x, 980);
  });
  g.fillStyle = 'rgba(255,255,255,0.5)'; g.font = `26px ${head}`;
  g.fillText(`최대 콤보 ${res.maxCombo} · ${dt.getFullYear()}.${dt.getMonth() + 1}.${dt.getDate()} · 포켓몬 리듬`, W / 2, 1040);
  return cv;
}
