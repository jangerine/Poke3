// 채보 편집기: 세로 타임라인에서 노트를 찍고, 옮기고, 지우고, 재생하며 녹음
import { Player, playHit, resumeCtx } from './audio.js';
import { DIFFS, clamp, escapeHtml, formatTime } from './util.js';
import { computeLevel, holdBlocks, soloHolds, HOLD_GAP } from './chartgen.js';
import { keyLabel } from './game.js';

const SNAPS = [[1, '1/4 (박)'], [2, '1/8'], [3, '1/12 (셋잇단)'], [4, '1/16'], [6, '1/24'], [8, '1/32'], [0, '자유']];
const TYPE_COLOR = { tap: ['#bff7ff', '#1fb4f0'], flick: ['#ffb3e1', '#ff2e93'], hold: ['#c8ffd9', '#22c766'] };

export function openEditor(root, opts) {
  const { song, buffer, settings } = opts;
  let diff = opts.diff;
  let notes = clone(opts.chart?.notes || []);
  let undo = [], redo = [];
  let dirty = false;
  let tool = 'tap', snap = 4, pps = 260, rate = 1, ticks = true, recording = false;
  let curT = 0, hover = null;
  let sel = new Set(), clip = null; // 선택한 노트들, 복사해 둔 노트
  const beats = song.beats && song.beats.length > 1 ? song.beats : makeBeats(song.bpm || 120, buffer.duration);
  const downPhase = song.downPhase || 0;
  const player = new Player(buffer);
  const peaks = wavePeaks(buffer);

  root.innerHTML = `
    <div class="ed-top">
      <span class="title">${escapeHtml(song.title)}</span>
      <select id="ed-diff" aria-label="난이도">${DIFFS.map(d => `<option value="${d.key}" ${d.key === diff ? 'selected' : ''}>${d.name}</option>`).join('')}</select>
      <button class="btn sm" id="ed-play">재생</button>
      <button class="btn sm" id="ed-rec">녹음</button>
      <button class="btn sm" id="ed-test">여기서 테스트</button>
      <button class="btn sm" id="ed-undo" title="Ctrl+Z">되돌리기</button>
      <button class="btn sm" id="ed-redo" title="Ctrl+Y">다시</button>
      <button class="btn sm primary" id="ed-save">저장</button>
      <button class="btn sm ghost" id="ed-exit">나가기</button>
    </div>
    <div class="ed-body">
      <div class="ed-canvas-wrap"><canvas id="ed-canvas"></canvas></div>
      <div class="ed-side">
        <div><b>노트 종류</b></div>
        <div class="tool-grid">
          <button class="btn sm" data-tool="tap">탭</button>
          <button class="btn sm" data-tool="flick">플릭</button>
          <button class="btn sm" data-tool="hold">홀드 (끌기)</button>
          <button class="btn sm" data-tool="crit">크리티컬 바꾸기</button>
          <button class="btn sm" data-tool="erase">지우개</button>
          <button class="btn sm" data-tool="select">선택·옮기기</button>
        </div>
        <label class="field"><span>박자 칸</span><select id="ed-snap">${SNAPS.map(([v, l]) => `<option value="${v}" ${v === snap ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field"><span>확대 <b id="ed-zoom-v"></b></span><input id="ed-zoom" type="range" min="80" max="900" step="10" value="${pps}"></label>
        <label class="field"><span>재생 빠르기 <b id="ed-rate-v">1.00배</b></span><input id="ed-rate" type="range" min="0.25" max="1" step="0.05" value="1"></label>
        <label class="field"><span>위치 <b id="ed-pos-v">0:00</b></span><input id="ed-pos" type="range" min="0" max="${buffer.duration.toFixed(2)}" step="0.01" value="0"></label>
        <label class="row" style="border:0;padding:0"><span>노트 지날 때 소리</span><span class="switch"><input type="checkbox" id="ed-ticks" checked><span></span></span></label>
        <div id="ed-stats" class="muted small"></div>
        <div class="sub-row">
          <button class="btn sm" id="ed-mirror">좌우 뒤집기</button>
          <button class="btn sm" id="ed-clear">모두 지우기</button>
        </div>
        <div class="sub-row">
          <button class="btn sm" id="ed-load">다른 난이도 불러오기</button>
          <button class="btn sm" id="ed-json">글자로 내보내기/가져오기</button>
        </div>
        <div class="ed-help">
          <b>사용법</b><br>
          빈 곳 클릭: 노트 놓기 · 노트 클릭: 선택<br>
          홀드: 시작점에서 위로 끌기<br>
          오른쪽 클릭 / <kbd>Delete</kbd>: 지우기<br>
          <kbd>Shift</kbd>+클릭: 크리티컬 바꾸기<br>
          휠: 앞뒤 이동 · <kbd>Ctrl</kbd>+휠: 확대<br>
          <kbd>Space</kbd>: 재생/정지 · <kbd>←</kbd><kbd>→</kbd>: 레인 옮기기 · <kbd>↑</kbd><kbd>↓</kbd>: 한 칸 옮기기<br>
          선택·옮기기 도구로 빈 곳을 끌면 여러 노트를 한꺼번에 골라요. <kbd>Ctrl</kbd>+클릭: 하나씩 더 고르기 · <kbd>Ctrl</kbd>+<kbd>A</kbd>: 모두 고르기<br>
          <kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>X</kbd>: 복사 / 잘라내기 · <kbd>Ctrl</kbd>+<kbd>V</kbd>: 지금 위치(가운데 선)에 붙이기 · <kbd>M</kbd>: 고른 노트 좌우 뒤집기 · <kbd>C</kbd>: 크리티컬 · <kbd>F</kbd>: 플릭<br>
          <kbd>W</kbd>: 노트 넓이 1칸 → 2칸 → 3칸 · <kbd>[</kbd> <kbd>]</kbd>: 롱노트 끝을 왼쪽/오른쪽으로 옮겨 슬라이드 만들기 · <kbd>D</kbd>: 플릭 방향 (위 → 오른쪽 → 왼쪽)<br>
          녹음 중에는 게임 키(${settings.keys.map(keyLabel).join(' ')})로 노트를 바로 찍어요.
        </div>
      </div>
    </div>`;

  const cv = root.querySelector('#ed-canvas');
  const g = cv.getContext('2d');
  let W = 0, H = 0;
  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  const ro = new ResizeObserver(resize); ro.observe(cv);

  // ---- 좌표 ----
  const laneW = () => Math.min(70, (W - 110) / 6);
  const laneX0 = () => Math.max(96, (W - laneW() * 6) / 2 + 30);
  const playY = () => H * 0.82;
  const tToY = (t) => playY() - (t - curT) * pps;
  const yToT = (y) => curT + (playY() - y) / pps;
  const xToLane = (x) => { const l = Math.floor((x - laneX0()) / laneW()); return l >= 0 && l < 6 ? l : -1; };

  function snapT(t) {
    if (!snap) return Math.round(t * 1000) / 1000;
    let i = 0, lo = 0, hi = beats.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; }
    i = lo;
    const a = beats[i], b = beats[i + 1] ?? (a + (beats[i] - beats[i - 1] || 0.5));
    const f = Math.round((t - a) / (b - a) * snap) / snap;
    return Math.round((a + f * (b - a)) * 1000) / 1000;
  }
  function gridStep(t, dir) {
    // 박자 칸 하나만큼 이동
    const d = snap || 4;
    let lo = 0, hi = beats.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; }
    const len = (beats[lo + 1] ?? beats[lo] + 0.5) - beats[lo];
    return snapT(t + dir * len / d);
  }

  function pushUndo() { undo.push(JSON.stringify(notes)); if (undo.length > 150) undo.shift(); redo = []; dirty = true; }
  function sortNotes() { notes.sort((a, b) => a.t - b.t || a.lane - b.lane); }
  function noteAt(x, y) {
    const lane = xToLane(x);
    if (lane < 0) return null;
    let best = null, bd = 14;
    for (const n of notes) {
      const w = n.w || 1;
      const ny = tToY(n.t);
      if (lane >= n.lane && lane < n.lane + w) {
        const d = Math.abs(ny - y);
        if (d < bd) { bd = d; best = n; }
      }
      if (n.type === 'hold' && y <= ny && y >= tToY(n.end) && !best) {
        const f = (yToT(y) - n.t) / Math.max(0.001, n.end - n.t);
        const p = n.to != null ? n.lane + (n.to - n.lane) * f : n.lane;
        if (lane >= Math.floor(p) && lane < Math.ceil(p + w)) best = n;
      }
    }
    return best;
  }

  // ---- 그리기 ----
  function draw() {
    if (!root.isConnected) return;
    raf = requestAnimationFrame(draw);
    if (player.playing) {
      const prevT = curT;
      curT = player.rawTime();
      if (curT >= buffer.duration) stop();
      if (ticks && curT > prevT) for (const n of notes) { if (n.t > prevT && n.t <= curT) { playHit(n.crit ? 'crit' : n.type === 'flick' ? 'flick' : 'tap'); break; } }
      posIn.value = curT; posV.textContent = formatTime(curT);
    }
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#070920'; g.fillRect(0, 0, W, H);
    const x0 = laneX0(), lw = laneW();
    const tTop = yToT(0), tBot = yToT(H);
    // 파형
    const wx = 8, ww = Math.min(80, x0 - 20);
    g.fillStyle = 'rgba(120,160,255,0.35)';
    for (let y = 0; y < H; y += 2) {
      const t = yToT(y);
      const i = Math.floor(t * 100);
      if (i < 0 || i >= peaks.length) continue;
      const v = peaks[i];
      g.fillRect(wx + ww / 2 - v * ww / 2, y, Math.max(1, v * ww), 2);
    }
    // 레인 바탕
    g.fillStyle = 'rgba(20,24,60,0.9)'; g.fillRect(x0, 0, lw * 6, H);
    // 격자
    const d = snap || 4;
    for (let i = 0; i < beats.length - 1; i++) {
      const a = beats[i], b = beats[i + 1];
      if (b < tBot || a > tTop) continue;
      for (let k = 0; k < d; k++) {
        const t = a + (b - a) * k / d;
        const y = tToY(t);
        const isBar = k === 0 && ((i - downPhase) % 4 + 4) % 4 === 0;
        g.strokeStyle = isBar ? 'rgba(255,255,255,0.55)' : k === 0 ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)';
        g.lineWidth = isBar ? 2 : 1;
        g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + lw * 6, y); g.stroke();
        if (isBar) { g.fillStyle = 'rgba(255,255,255,0.5)'; g.font = '11px system-ui'; g.textAlign = 'right'; g.fillText(String(Math.floor((i - downPhase) / 4) + 1), x0 - 4, y + 4); }
      }
    }
    for (let l = 0; l <= 6; l++) { g.strokeStyle = l % 3 === 0 ? 'rgba(160,200,255,0.4)' : 'rgba(160,200,255,0.15)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x0 + l * lw, 0); g.lineTo(x0 + l * lw, H); g.stroke(); }
    // 노트
    const nh = 12;
    for (const n of notes) {
      const endT = n.end || n.t;
      if (endT < tBot - 0.2 || n.t > tTop + 0.2) continue;
      const nw = n.w || 1;
      const x = x0 + n.lane * lw + 3, w = lw * nw - 6;
      if (n.type === 'hold') {
        const y1 = tToY(n.t), y2 = tToY(n.end);
        g.fillStyle = n.crit ? 'rgba(255,210,80,0.45)' : 'rgba(90,255,160,0.4)';
        const xe = x0 + (n.to != null ? n.to : n.lane) * lw + 3;
        // 슬라이드는 비스듬한 띠
        g.beginPath(); g.moveTo(x + w * 0.1, y1); g.lineTo(x + w * 0.9, y1); g.lineTo(xe + w * 0.9, y2); g.lineTo(xe + w * 0.1, y2); g.closePath(); g.fill();
        drawNote(xe, y2, w, nh * 0.8, n.crit ? ['#fff0a8', '#ffbf2e'] : ['#c8ffd9', '#38d679'], false);
      }
      const col = n.crit ? ['#fff2a6', '#ffb300'] : TYPE_COLOR[n.type];
      drawNote(x, tToY(n.t), w, nh, col, n.type === 'flick', n.dir || 0);
      if (sel.has(n)) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.setLineDash([4, 3]); g.strokeRect(x - 3, tToY(n.t) - nh / 2 - 3, w + 6, nh + 6); g.setLineDash([]); }
      // 롱노트 중에 다른 노트가 겹치면 빨간 테두리로 알려줘요 (저장할 때 빠져요)
      if (holdBlocks(notes, n.t, n)) { g.strokeStyle = '#ff4f6d'; g.lineWidth = 2; g.strokeRect(x - 2, tToY(n.t) - nh / 2 - 2, w + 4, nh + 4); }
    }
    // 끌어서 고르는 네모
    if (drag && drag.kind === 'box') {
      g.fillStyle = 'rgba(120,180,255,0.12)'; g.strokeStyle = 'rgba(160,210,255,0.9)'; g.lineWidth = 1.5;
      const bx = Math.min(drag.x0, drag.x1), by = Math.min(drag.y0, drag.y1), bw = Math.abs(drag.x1 - drag.x0), bh = Math.abs(drag.y1 - drag.y0);
      g.fillRect(bx, by, bw, bh); g.strokeRect(bx, by, bw, bh);
    }
    // 놓을 자리 미리보기
    if (hover && !player.playing && tool !== 'erase' && tool !== 'select' && tool !== 'crit' && !drag) {
      const x = x0 + hover.lane * lw + 3;
      g.globalAlpha = 0.4; drawNote(x, tToY(hover.t), lw - 6, nh, TYPE_COLOR[tool === 'hold' ? 'hold' : tool] || TYPE_COLOR.tap, tool === 'flick'); g.globalAlpha = 1;
    }
    // 홀드 끌기 미리보기
    if (drag && drag.kind === 'newhold') {
      const x = x0 + drag.lane * lw + 3;
      const y1 = tToY(drag.t), y2 = tToY(drag.end);
      g.fillStyle = 'rgba(90,255,160,0.35)'; g.fillRect(x + (lw - 6) * 0.15, Math.min(y1, y2), (lw - 6) * 0.7, Math.abs(y1 - y2));
    }
    // 재생선
    g.strokeStyle = recording ? '#ff4f6d' : '#39d5ff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, playY()); g.lineTo(W, playY()); g.stroke();
    g.fillStyle = '#fff'; g.font = '12px system-ui'; g.textAlign = 'left';
    g.fillText(`${formatTime(curT)}.${String(Math.floor((curT % 1) * 1000)).padStart(3, '0')}`, x0 + lw * 6 + 8, playY() - 6);
    if (recording) { g.fillStyle = '#ff4f6d'; g.fillText('● 녹음 중', x0 + lw * 6 + 8, playY() + 16); }
  }
  function drawNote(x, y, w, h, [a, b], flick, dir = 0) {
    const gr = g.createLinearGradient(0, y - h / 2, 0, y + h / 2);
    gr.addColorStop(0, a); gr.addColorStop(1, b);
    g.fillStyle = gr;
    g.beginPath(); g.roundRect ? g.roundRect(x, y - h / 2, w, h, h / 2) : g.rect(x, y - h / 2, w, h); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1; g.stroke();
    if (flick) { const cx = x + w / 2; g.fillStyle = '#ff8fd0'; g.beginPath(); g.moveTo(cx + dir * 11, y - h / 2 - 9); g.lineTo(cx + 8 - dir * 3, y - h / 2 - 1); g.lineTo(cx - 8 - dir * 3, y - h / 2 - 1); g.closePath(); g.fill(); }
  }

  // ---- 입력 ----
  let drag = null;
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('pointerdown', (e) => {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const lane = xToLane(x);
    const hit = noteAt(x, y);
    try { cv.setPointerCapture(e.pointerId); } catch (_) {}
    if (e.button === 2 || tool === 'erase') { if (hit) { pushUndo(); notes = notes.filter(n => n !== hit); sel.delete(hit); stats(); } return; }
    if (lane < 0 && tool === 'select' && !hit) {
      if (!(e.ctrlKey || e.metaKey)) sel = new Set();
      drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, base: new Set(sel) }; return;
    }
    if (lane < 0) { drag = { kind: 'scroll', y, t0: curT }; return; }
    if (hit) {
      if (e.shiftKey || tool === 'crit') { pushUndo(); hit.crit = !hit.crit; stats(); return; }
      if (e.ctrlKey || e.metaKey) { if (sel.has(hit)) sel.delete(hit); else sel.add(hit); stats(); return; }
      if (!sel.has(hit)) sel = new Set([hit]);
      const group = [...sel].map(n => ({ n, t: n.t, lane: n.lane, end: n.end }));
      drag = { kind: 'move', note: hit, dy: y - tToY(hit.t), lane0: hit.lane, t0: hit.t, group, moved: false };
      return;
    }
    if (tool === 'select') {
      if (!(e.ctrlKey || e.metaKey)) sel = new Set();
      drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, base: new Set(sel) };
      return;
    }
    const t = snapT(yToT(y));
    if (t < 0 || t > buffer.duration) return;
    if (tool === 'hold') { drag = { kind: 'newhold', lane, t, end: t }; return; }
    if (holdBlocks(notes, t)) { toastEd('롱노트가 있는 동안에는 다른 노트를 놓을 수 없어요'); return; }
    pushUndo();
    const n = { t, lane, type: tool === 'flick' ? 'flick' : 'tap' };
    notes.push(n); sortNotes(); sel = new Set([n]); stats();
  });
  cv.addEventListener('pointermove', (e) => {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const lane = xToLane(x);
    hover = lane >= 0 ? { lane, t: snapT(yToT(y)) } : null;
    if (!drag) return;
    if (drag.kind === 'scroll') { curT = clamp(drag.t0 + (y - drag.y) / pps, -1, buffer.duration); syncPos(); }
    else if (drag.kind === 'newhold') { drag.end = Math.max(drag.t, snapT(yToT(y))); }
    else if (drag.kind === 'box') { drag.x1 = x; drag.y1 = y; boxSelect(); }
    else if (drag.kind === 'move') {
      const nt = snapT(yToT(y - drag.dy));
      let dl = (lane >= 0 ? lane : drag.note.lane) - drag.lane0;
      // 묶음이 레인 밖으로 나가지 않게
      const lmin = Math.min(...drag.group.map(o => o.lane)), lmax = Math.max(...drag.group.map(o => o.lane));
      dl = clamp(dl, -lmin, 5 - lmax);
      let dt = nt - drag.t0;
      const tmin = Math.min(...drag.group.map(o => o.t));
      if (tmin + dt < 0) dt = -tmin;
      if (!drag.moved && (Math.abs(dt) > 1e-4 || dl !== 0)) { pushUndo(); drag.moved = true; }
      if (drag.moved) for (const o of drag.group) {
        o.n.t = Math.round((o.t + dt) * 1000) / 1000; o.n.lane = o.lane + dl;
        if (o.n.type === 'hold') o.n.end = Math.round((o.end + dt) * 1000) / 1000;
      }
    }
  });
  function boxSelect() {
    const l0 = Math.min(drag.x0, drag.x1), l1 = Math.max(drag.x0, drag.x1);
    const ta = yToT(Math.max(drag.y0, drag.y1)), tb = yToT(Math.min(drag.y0, drag.y1));
    const lw = laneW(), x0 = laneX0();
    sel = new Set(drag.base);
    for (const n of notes) {
      const nx0 = x0 + n.lane * lw, nx1 = nx0 + lw;
      if (nx1 < l0 || nx0 > l1) continue;
      const ne = n.type === 'hold' ? n.end : n.t;
      if (ne < ta || n.t > tb) continue;
      sel.add(n);
    }
  }
  const endDrag = () => {
    if (drag && drag.kind === 'newhold') {
      const isHold = drag.end - drag.t >= 0.05;
      const n = isHold ? { t: drag.t, lane: drag.lane, type: 'hold', end: drag.end } : { t: drag.t, lane: drag.lane, type: 'tap' };
      const clash = holdBlocks(notes, n.t) || (isHold && notes.some(o => o.t >= n.t - 0.001 && o.t <= n.end + HOLD_GAP));
      if (clash) toastEd(isHold ? '롱노트 사이에 다른 노트가 있어서 놓지 않았어요' : '롱노트가 있는 동안에는 다른 노트를 놓을 수 없어요');
      else { pushUndo(); notes.push(n); sel = new Set([n]); }
    }
    if (drag && drag.kind === 'move' && drag.moved) sortNotes();
    drag = null; stats();
  };
  cv.addEventListener('pointerup', endDrag);
  cv.addEventListener('pointercancel', endDrag);
  cv.addEventListener('pointerleave', () => { hover = null; });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { pps = clamp(pps * (e.deltaY < 0 ? 1.1 : 0.9), 80, 900); zoomIn.value = pps; zoomV(); return; }
    if (player.playing) return;
    curT = clamp(curT - e.deltaY / pps * 0.6, -1, buffer.duration); syncPos();
  }, { passive: false });

  const onKey = (e) => {
    if (!root.isConnected) { cleanup(); return; }
    if (!document.querySelector('#scr-editor.active')) return;
    if (e.target.matches?.('input[type=text], textarea, input[type=number]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); return; }
    if (mod && e.code === 'KeyZ') { e.preventDefault(); doUndo(); return; }
    if (mod && (e.code === 'KeyY' || (e.shiftKey && e.code === 'KeyZ'))) { e.preventDefault(); doRedo(); return; }
    if (mod && e.code === 'KeyS') { e.preventDefault(); save(diff); return; }
    if (recording && player.playing) {
      const lane = settings.keys.indexOf(e.code);
      if (lane >= 0 && !e.repeat) {
        e.preventDefault();
        pushUndo();
        const t = snapT(player.eventTime(e.timeStamp) - (settings.offset || 0) / 1000 - (song.offset || 0) / 1000);
        if (holdBlocks(notes, t)) toastEd('롱노트가 있는 동안에는 다른 노트를 놓을 수 없어요');
        else if (!notes.some(n => n.lane === lane && Math.abs(n.t - t) < 0.02)) { notes.push({ t, lane, type: tool === 'flick' ? 'flick' : 'tap' }); sortNotes(); stats(); }
        return;
      }
    }
    if (mod && e.code === 'KeyA') { e.preventDefault(); sel = new Set(notes); stats(); return; }
    if (mod && e.code === 'KeyV') { e.preventDefault(); pasteAt(snapT(Math.max(0, curT))); return; }
    if (e.code === 'Escape') { sel = new Set(); stats(); return; }
    if (!sel.size) return;
    const list = [...sel];
    if (mod && (e.code === 'KeyC' || e.code === 'KeyX')) {
      e.preventDefault();
      const t0 = Math.min(...list.map(n => n.t));
      clip = list.map(n => ({ ...n, t: n.t - t0, ...(n.type === 'hold' ? { end: n.end - t0 } : {}) }));
      if (e.code === 'KeyX') { pushUndo(); notes = notes.filter(n => !sel.has(n)); sel = new Set(); stats(); }
      toastEd(`노트 ${clip.length}개를 ${e.code === 'KeyX' ? '잘라' : '복사해'} 뒀어요. 붙일 위치에서 Ctrl+V`);
      return;
    }
    if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); pushUndo(); notes = notes.filter(n => !sel.has(n)); sel = new Set(); stats(); }
    else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      e.preventDefault();
      const d = e.code === 'ArrowRight' ? 1 : -1;
      if (list.every(n => n.lane + d >= 0 && n.lane + d + (n.w || 1) <= 6 && (n.to == null || (n.to + d >= 0 && n.to + d + (n.w || 1) <= 6)))) { pushUndo(); list.forEach(n => { n.lane += d; if (n.to != null) n.to += d; }); }
    }
    else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      e.preventDefault(); pushUndo();
      const first = list.reduce((a, b) => a.t <= b.t ? a : b);
      const dt = gridStep(first.t, e.code === 'ArrowUp' ? 1 : -1) - first.t;
      if (first.t + dt >= 0) list.forEach(n => { n.t = Math.round((n.t + dt) * 1000) / 1000; if (n.type === 'hold') n.end = Math.round((n.end + dt) * 1000) / 1000; });
      sortNotes();
    } else if (e.code === 'KeyC') { pushUndo(); const on = !list.every(n => n.crit); list.forEach(n => n.crit = on); stats(); }
    else if (e.code === 'KeyF') { pushUndo(); const tap = list.filter(n => n.type !== 'hold'); const toF = !tap.every(n => n.type === 'flick'); tap.forEach(n => n.type = toF ? 'flick' : 'tap'); stats(); }
    else if (e.code === 'KeyM') { pushUndo(); list.forEach(mirrorNote); }
    else if (e.code === 'KeyW') {
      // 넓이 1 → 2 → 3 → 1 (오른쪽 끝을 넘지 않게)
      pushUndo();
      list.forEach(n => {
        let w = ((n.w || 1) % 3) + 1;
        n.lane = Math.min(n.lane, 6 - w); if (n.to != null) n.to = Math.min(n.to, 6 - w);
        if (w === 1) delete n.w; else n.w = w;
      });
      toastEd(`넓이: ${list[0].w || 1}칸`); stats();
    }
    else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      const holds = list.filter(n => n.type === 'hold');
      if (!holds.length) { toastEd('슬라이드는 롱노트를 골라야 만들 수 있어요'); return; }
      pushUndo();
      const d = e.code === 'BracketRight' ? 1 : -1;
      holds.forEach(n => {
        const to = Math.max(0, Math.min(6 - (n.w || 1), (n.to ?? n.lane) + d));
        if (to === n.lane) delete n.to; else n.to = to;
      });
      toastEd(holds[0].to != null ? `슬라이드: ${holds[0].lane + 1}번 → ${holds[0].to + 1}번 레인` : '슬라이드를 없앴어요'); stats();
    }
    else if (e.code === 'KeyD') {
      const fl = list.filter(n => n.type === 'flick');
      if (!fl.length) { toastEd('플릭 노트를 골라 주세요'); return; }
      pushUndo();
      fl.forEach(n => { const nd = n.dir === 1 ? -1 : n.dir === -1 ? 0 : 1; if (nd) n.dir = nd; else delete n.dir; });
      toastEd(`플릭 방향: ${fl[0].dir === 1 ? '오른쪽' : fl[0].dir === -1 ? '왼쪽' : '위'}`); stats();
    }
  };
  function pasteAt(t) {
    if (!clip?.length) return;
    pushUndo();
    const added = clip.map(n => ({ ...n, t: Math.round((n.t + t) * 1000) / 1000, ...(n.type === 'hold' ? { end: Math.round((n.end + t) * 1000) / 1000 } : {}) }));
    // 같은 자리에 이미 있는 노트는 빼요
    const fresh = added.filter(a => !notes.some(n => n.lane === a.lane && Math.abs(n.t - a.t) < 0.02));
    notes.push(...fresh); sortNotes(); sel = new Set(fresh); stats();
  }
  let toastTimer = null;
  function toastEd(msg) {
    const el = root.querySelector('#ed-stats');
    if (!el) return;
    const keep = el.dataset.msg = msg;
    stats();
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { if (el.dataset.msg === keep) { delete el.dataset.msg; stats(); } }, 2500);
  }
  window.addEventListener('keydown', onKey);

  // ---- 버튼 ----
  const $ = (s) => root.querySelector(s);
  const posIn = $('#ed-pos'), posV = $('#ed-pos-v'), zoomIn = $('#ed-zoom');
  const syncPos = () => { posIn.value = curT; posV.textContent = formatTime(curT); };
  const zoomV = () => { $('#ed-zoom-v').textContent = Math.round(pps / 2.6) + '%'; };
  zoomV();
  posIn.oninput = () => { if (player.playing) stop(); curT = +posIn.value; posV.textContent = formatTime(curT); };
  zoomIn.oninput = () => { pps = +zoomIn.value; zoomV(); };
  $('#ed-rate').oninput = (e) => { rate = +e.target.value; $('#ed-rate-v').textContent = rate.toFixed(2) + '배'; if (player.playing) { stop(); play(); } };
  $('#ed-snap').onchange = (e) => { snap = +e.target.value; };
  $('#ed-ticks').onchange = (e) => { ticks = e.target.checked; };
  root.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { tool = b.dataset.tool; markTool(); });
  const markTool = () => root.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
  markTool();

  async function play() { await resumeCtx(); player.play(Math.max(0, curT), 0.05, rate); $('#ed-play').textContent = '정지'; }
  function stop() { if (player.playing) { curT = player.rawTime(); player.stop(); } recording = false; $('#ed-play').textContent = '재생'; $('#ed-rec').classList.remove('primary'); syncPos(); }
  function togglePlay() { if (player.playing) stop(); else play(); }
  $('#ed-play').onclick = togglePlay;
  $('#ed-rec').onclick = () => { if (recording) { stop(); return; } recording = true; $('#ed-rec').classList.add('primary'); if (!player.playing) play(); };
  $('#ed-test').onclick = () => { stop(); opts.onTest(clone(notes), Math.max(0, curT)); };
  function doUndo() { if (!undo.length) return; redo.push(JSON.stringify(notes)); notes = JSON.parse(undo.pop()); sel = new Set(); stats(); }
  function doRedo() { if (!redo.length) return; undo.push(JSON.stringify(notes)); notes = JSON.parse(redo.pop()); sel = new Set(); stats(); }
  $('#ed-undo').onclick = doUndo; $('#ed-redo').onclick = doRedo;
  async function save(asDiff) {
    sortNotes();
    // 옮기기, 붙이기, 글자 가져오기로 생긴 겹침도 저장할 때 정리해요
    const solo = soloHolds(notes);
    if (solo.length < notes.length) {
      const gone = notes.length - solo.length;
      pushUndo();
      notes.length = 0; notes.push(...solo); sel = new Set(); sortNotes(); stats();
      toastEd(`롱노트와 겹친 노트 ${gone}개를 빼고 저장했어요`);
    }
    await opts.onSave(clone(notes), asDiff); dirty = false;
  }
  $('#ed-save').onclick = () => save(diff);
  $('#ed-diff').onchange = (e) => {
    const nd = e.target.value;
    if (nd === diff) return;
    // 바꾼 난이도의 채보를 불러올지, 지금 채보를 그 난이도로 저장할지는 ‘다른 난이도 불러오기’에서 고름
    diff = nd;
    const c = opts.getChart(nd);
    if (c) { pushUndo(); notes = clone(c.notes); sel = new Set(); stats(); }
  };
  $('#ed-load').onclick = () => {
    prompt2('어느 난이도 채보를 불러올까요?', DIFFS.map(d => [d.key, d.name]), (k) => {
      const c = opts.getChart(k);
      if (!c) return;
      pushUndo(); notes = clone(c.notes); sel = new Set(); stats();
    });
  };
  $('#ed-mirror').onclick = () => { pushUndo(); notes.forEach(mirrorNote); };
  function mirrorNote(n) {
    const w = n.w || 1;
    n.lane = 6 - n.lane - w;
    if (n.to != null) n.to = 6 - n.to - w;
    if (n.dir) n.dir = -n.dir;
  }
  $('#ed-clear').onclick = () => { if (!notes.length) return; pushUndo(); notes = []; sel = new Set(); stats(); };
  $('#ed-json').onclick = () => jsonBox();
  $('#ed-exit').onclick = () => {
    if (dirty) {
      prompt2('저장하지 않은 변경이 있어요', [['save', '저장하고 나가기'], ['drop', '저장 안 하고 나가기'], ['stay', '계속 편집']], async (k) => {
        if (k === 'save') { await save(diff); exit(); } else if (k === 'drop') exit();
      });
    } else exit();
  };
  function exit() { cleanup(); opts.onExit(); }

  function prompt2(title, choices, cb) {
    const box = document.createElement('div');
    box.className = 'overlay';
    box.innerHTML = `<div class="panel center"><h3>${escapeHtml(title)}</h3>${choices.map(([k, l]) => `<button class="btn" data-k="${k}">${escapeHtml(l)}</button>`).join('')}<button class="btn ghost" data-k="">취소</button></div>`;
    document.body.appendChild(box);
    box.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) { if (e.target === box) box.remove(); return; } box.remove(); if (b.dataset.k) cb(b.dataset.k); });
  }
  function jsonBox() {
    const box = document.createElement('div');
    box.className = 'overlay';
    box.innerHTML = `<div class="panel"><h3>채보 글자</h3><p class="muted small">복사해서 보관하거나, 다른 채보 글자를 붙여 넣고 ‘가져오기’를 누르세요.</p><textarea id="ej-t"></textarea><div class="modal-actions"><button class="btn" data-k="copy">복사</button><button class="btn" data-k="import">가져오기</button><button class="btn primary" data-k="x">닫기</button></div></div>`;
    document.body.appendChild(box);
    const ta = box.querySelector('#ej-t');
    ta.value = JSON.stringify({ app: 'pokerhythm-chart', title: song.title, bpm: song.bpm, diff, notes });
    box.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.k === 'copy') { try { await navigator.clipboard.writeText(ta.value); b.textContent = '복사했어요'; } catch (_) { ta.select(); } }
      else if (b.dataset.k === 'import') {
        try {
          const d = JSON.parse(ta.value);
          const arr = Array.isArray(d) ? d : d.notes;
          if (!Array.isArray(arr)) throw 0;
          const clean = arr.filter(n => n && isFinite(n.t) && n.lane >= 0 && n.lane <= 5).map(n => {
            const o = { t: +n.t, lane: n.lane | 0, type: ['tap', 'flick', 'hold'].includes(n.type) ? n.type : 'tap' };
            if (n.crit) o.crit = true;
            const w = Math.max(1, Math.min(3, n.w | 0 || 1));
            if (w > 1) { o.w = w; o.lane = Math.min(o.lane, 6 - w); }
            if (o.type === 'hold') {
              o.end = Math.max(o.t + 0.05, +n.end || o.t + 0.5);
              if (n.to != null && isFinite(n.to)) { const to = Math.max(0, Math.min(6 - w, n.to | 0)); if (to !== o.lane) o.to = to; }
            }
            if (o.type === 'flick' && (n.dir === 1 || n.dir === -1)) o.dir = n.dir;
            return o;
          });
          pushUndo(); notes = clean; sortNotes(); stats(); box.remove();
        } catch (_) { b.textContent = '글자가 올바르지 않아요'; }
      } else box.remove();
    });
  }
  function stats() {
    const c = { tap: 0, flick: 0, hold: 0 }; let crit = 0;
    notes.forEach(n => { c[n.type]++; if (n.crit) crit++; });
    $('#ed-stats').innerHTML = `노트 ${notes.length}개 (탭 ${c.tap} · 플릭 ${c.flick} · 홀드 ${c.hold} · 크리티컬 ${crit})<br>예상 레벨 ${computeLevel(notes, diff)} · BPM ${Math.round(song.bpm)}${sel.size ? `<br><b>고른 노트 ${sel.size}개</b>` : ''}${$('#ed-stats').dataset.msg ? `<br><b style="color:var(--yellow)">${$('#ed-stats').dataset.msg}</b>` : ''}`;
  }
  function cleanup() { window.removeEventListener('keydown', onKey); ro.disconnect(); cancelAnimationFrame(raf); player.stop(); }
  stats();
  let raf = requestAnimationFrame(draw);
}

function clone(a) { return JSON.parse(JSON.stringify(a)); }

function makeBeats(bpm, dur) {
  const out = [], p = 60 / bpm;
  for (let t = 0; t < dur + p; t += p) out.push(Math.round(t * 1000) / 1000);
  return out;
}

function wavePeaks(buffer) {
  const d = buffer.getChannelData(0);
  const step = Math.floor(buffer.sampleRate / 100);
  const n = Math.ceil(d.length / step);
  const out = new Float32Array(n);
  let mx = 0;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let k = i * step; k < Math.min(d.length, (i + 1) * step); k += 4) { const v = Math.abs(d[k]); if (v > m) m = v; }
    out[i] = m; if (m > mx) mx = m;
  }
  if (mx > 0) for (let i = 0; i < n; i++) out[i] /= mx;
  return out;
}
