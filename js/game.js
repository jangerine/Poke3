// 게임 화면: 원근 레인, 노트 이동, 판정, 점수, 효과
import { JUDGE_LEVELS } from './settings.js';
import { Player, playHit, getCtx, outputLatency } from './audio.js';
import { clamp } from './util.js';
import { PixelScene } from './pixelbg.js';

export const WINDOWS = JUDGE_LEVELS.normal;
const MULT = { perfect: 1, great: 0.8, good: 0.5, bad: 0.2, miss: 0 };
const JCOLOR = {
  perfect: ['#fff27a', '#ff7ad9'], great: ['#ff9ad5', '#ff5fae'], good: ['#7fd8ff', '#3aa0ff'],
  bad: ['#9db4ff', '#6c7dff'], miss: ['#c8c8d0', '#8a8a96'],
};
const JTEXT = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', bad: 'BAD', miss: 'MISS' };
const LIFE_DELTA = { perfect: 2, great: 1, good: 0, bad: -30, miss: -60 };

export function speedToApproach(speed) {
  return 0.35 + (12 - clamp(speed, 1, 12)) * 0.13;
}

export class Game {
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.c2 = canvas.getContext('2d');
    this.song = opts.song;
    this.buffer = opts.buffer;
    this.s = opts.settings;
    this.onEnd = opts.onEnd || (() => {});
    this.onPauseChange = opts.onPauseChange || (() => {});
    this.onLoop = opts.onLoop || null;
    this.bgImage = opts.bgImage || null;
    this.friends = opts.friends || [];   // 사용자가 넣은 도트 친구 사진
    this.team = opts.team || [];         // 파트너 팀: { name, img, skill, value }
    this.pixel = new PixelScene();
    this.partner = opts.partner || null;
    this.startCombo = opts.startCombo || 0;
    // 최고 기록과 비교: 지난 최고 판의 2초마다 점수 (pace[k] = 2k초 때 점수)
    this.paceRef = Array.isArray(opts.pace) && opts.pace.length > 1 ? opts.pace : null;
    this.medleyInfo = opts.medleyInfo || null; // 파트너 사진 (사용자가 넣은 사진)
    this.pfx = { jump: 0, sad: 0 };
    this.diff = opts.diff;
    this.practice = opts.practice || null; // {start, rate}
    this.auto = !!opts.auto;
    this.rate = this.practice?.rate || 1;
    this.approach = speedToApproach(this.s.speed);
    // 판정 넓이: 보통 / 넓게(터치나 처음 하는 사람용)
    const lv = JUDGE_LEVELS[this.s.judgeLevel] || JUDGE_LEVELS[this.s.judgeWide ? 'wide' : 'normal'];
    this.win = { perfect: lv.perfect, great: lv.great, good: lv.good, bad: lv.bad };
    this.player = new Player(this.buffer, this.s.normalize === false ? 1 : (this.song?.gain || 1));
    this.level = opts.chart.level;
    this.beats = Array.isArray(this.song?.beats) ? this.song.beats : null;
    this.beatI = 0;
    this.milestone = null;
    this._setupNotes(opts.chart.notes);
    this._bind();
    this.resize();
    this.state = 'ready';
  }

  _setupNotes(src) {
    const mirror = this.s.mirror;
    const start = this.practice?.start || 0;
    // 레인 섞기: 레인끼리 통째로 바꾸므로 겹치는 노트가 생기지 않아요
    let perm = [0, 1, 2, 3, 4, 5];
    if (this.s.laneRandom && !this.auto) {
      for (let i = 5; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    }
    this.lanePerm = perm;
    const ident = perm.every((v, i) => v === i);
    const place = (l, w) => {
      let x = mirror ? 6 - l - w : l;
      if (!ident) x = w > 1 ? clamp(perm[clamp(x, 0, 5)], 0, 6 - w) : perm[x];
      return clamp(x, 0, 6 - w);
    };
    this.notes = src.map((n, i) => {
      const w = clamp(Math.round(n.w || 1), 1, 3);
      const lane = place(clamp(n.lane, 0, 6 - w), w);
      let to = n.type === 'hold' && n.to != null ? place(clamp(n.to, 0, 6 - w), w) : null;
      if (to === lane) to = null;
      const dir = n.type === 'flick' && n.dir ? (mirror ? -n.dir : n.dir) : 0;
      const o = { ...n, lane, w, id: i, j: null, tj: null, holding: false, skip: (n.t < start - 0.01) };
      if (to != null) o.to = to; else delete o.to;
      if (dir) o.dir = dir; else delete o.dir;
      return o;
    }).sort((a, b) => a.t - b.t);
    this.laneNotes = [[], [], [], [], [], []];
    for (const n of this.notes) for (let l = n.lane; l < n.lane + n.w; l++) this.laneNotes[l].push(n);
    this.laneIdx = [0, 0, 0, 0, 0, 0];
    // 점수 가중치
    let total = 0, count = 0, ticks = 0;
    // 홀드 중간 콤보: 반 박자마다 한 번
    const step = 60 / clamp(this.song?.bpm || 120, 40, 400) / 2;
    for (const n of this.notes) {
      if (n.type === 'hold') {
        n.ticks = [];
        for (let tt = n.t + step; tt < n.end - step * 0.45; tt += step) n.ticks.push(tt);
        n.ti = 0;
      }
      if (n.skip) continue;
      if (n.type === 'hold') ticks += n.ticks.length;
      const w = n.crit ? 2 : 1;
      total += w * (n.type === 'hold' ? 2 : 1);
      count += n.type === 'hold' ? 2 : 1;
    }
    this.totalWeight = Math.max(1, total);
    this.totalCount = count;
    this.totalTicks = ticks;
    this.tickHits = 0;
    this.banner = null;
    this.lastTime = this.notes.reduce((m, n) => Math.max(m, n.end || n.t), 0);
    this.drawStart = 0;
    this.score = 0; this.dispScore = 0;
    this.paceRec = []; this.paceNext = 0;
    this.combo = this.startCombo || 0; this.maxCombo = 0;
    this.comboBase = this.combo; this.chainMax = this.combo; // 메들리에서 이어받은 콤보
    this.counts = { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
    this.fast = 0; this.late = 0;
    this.judged = 0;
    this.life = 1000; this.failed = false;
    this.hitErrors = [];
    this.fx = []; this.popup = null; this.comboPop = 0;
    this.laneFlash = new Float32Array(6);
    this.laneHeld = [0, 0, 0, 0, 0, 0];
    this.pointers = new Map();
    this.pendingFlicks = [];
    // 파트너 스킬: 곡 사이사이에 팀 순서대로 한 번씩 켜져요
    const first = this.notes.find(n => !n.skip);
    const t0 = first ? first.t : 0, span = Math.max(4, this.lastTime - t0);
    this.skills = (this.team || []).map((m, i) => ({ ...m, at: t0 + span * (0.12 + i * 0.16), done: false, until: 0 }));
    this.skillBonus = 0; this.skillBanner = null;
  }

  // 지금(또는 그 노트 시간에) 켜져 있는 스킬
  _skillAt(kind, t) {
    for (const sk of this.skills) if (sk.done && sk.skill === kind && t >= sk.at - 0.05 && t < sk.until) return sk;
    return null;
  }

  _bind() {
    this._onKeyDown = (e) => this.keyDown(e);
    this._onKeyUp = (e) => this.keyUp(e);
    this._onResize = () => this.resize();
    this._onPD = (e) => this.pointerDown(e);
    this._onPM = (e) => this.pointerMove(e);
    this._onPU = (e) => this.pointerUp(e);
    this._onVis = () => { if (document.hidden && this.state === 'playing') this.pause(); };
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', this._onVis);
    this.canvas.addEventListener('pointerdown', this._onPD);
    window.addEventListener('pointermove', this._onPM);
    window.addEventListener('pointerup', this._onPU);
    window.addEventListener('pointercancel', this._onPU);
    // 게임패드: 4ms마다 버튼 상태 확인
    this.padPrev = [false, false, false, false, false, false];
    this.padStartPrev = false;
    if (navigator.getGamepads) this.padTimer = setInterval(() => this._pollPad(), 4);
  }

  _pollPad() {
    let pads;
    try { pads = navigator.getGamepads(); } catch (e) { return; }
    const gp = pads && [...pads].find(p => p && p.connected);
    if (!gp) return;
    const map = Array.isArray(this.s.pad) ? this.s.pad : [14, 12, 15, 2, 3, 1];
    const isDown = (i) => { const b = gp.buttons[i]; return !!b && (b.pressed || b.value > 0.5); };
    const st = isDown(9);
    if (st && !this.padStartPrev) {
      if (this.state === 'playing') this.pause(); else if (this.state === 'paused') this.resume();
    }
    this.padStartPrev = st;
    if (this.state !== 'playing' || this.auto) { this.padPrev = map.map(isDown); return; }
    const t = this.player.eventTime(performance.now()) - this.offsetSec() - this.judgeOff();
    for (let lane = 0; lane < 6; lane++) {
      const d = isDown(map[lane]);
      if (d && !this.padPrev[lane]) this.press(lane, t, 'key');
      else if (!d && this.padPrev[lane]) this.release(lane, t);
      this.padPrev[lane] = d;
    }
  }

  destroy() {
    this.state = 'dead';
    cancelAnimationFrame(this.raf);
    this.player.stop();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVis);
    this.canvas.removeEventListener('pointerdown', this._onPD);
    window.removeEventListener('pointermove', this._onPM);
    window.removeEventListener('pointerup', this._onPU);
    window.removeEventListener('pointercancel', this._onPU);
    clearInterval(this.padTimer);
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = this.canvas.clientWidth || window.innerWidth, H = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.round(W * dpr); this.canvas.height = Math.round(H * dpr);
    this.c2.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.W = W; this.H = H;
    const portrait = H > W * 1.1;
    this.portrait = portrait;
    // deep: 레인이 화면 위쪽 한 점으로 모이는 깊은 원근 무대 (기본), classic: 예전 무대
    this.deep = this.s.stage !== 'classic';
    const raise = clamp(this.s.judgeRaise || 0, 0, 20) / 100;
    this.judgeY = H * ((portrait ? 0.8 : this.deep ? 0.8 : 0.84) - raise);
    const scale = this.s.laneWidth || 1;
    this.laneW = (this.deep && !portrait ? Math.min(W * 0.135, H * 0.25) : Math.min(W * (portrait ? 0.158 : 0.12), H * 0.16)) * scale;
    this.cx = W / 2;
    if (this.deep) {
      const D = H * (portrait ? 1.05 : 0.95);
      this.horizonY = this.judgeY - D;
      // 화면 맨 위(살짝 위)에서 노트가 나타나도록 원근 깊이 계산
      this.zFar = D / Math.max(H * 0.1, -H * 0.03 - this.horizonY);
    } else {
      this.horizonY = this.judgeY - H * 1.25;
      this.zFar = (H * 1.25) / Math.max(H * 0.2, H * 1.25 - this.judgeY - H * 0.03);
    }
    this.K = this.zFar - 1;
  }

  proj(laneX, z) {
    return [this.cx + (laneX - 3) * this.laneW / z, this.horizonY + (this.judgeY - this.horizonY) / z];
  }
  zOf(dt) { return 1 + this.K * (dt / this.approach); }

  // 시간 (오프셋 반영)
  offsetSec() { return (this.s.offset || 0) / 1000 + (this.s.autoLatency ? outputLatency() : 0); }
  now() { return this.player.rawTime() - this.offsetSec(); }
  evTime(e) { return this.player.eventTime(e.timeStamp || performance.now()) - this.offsetSec() - this.judgeOff(); }
  judgeOff() { return (this.s.judgeOffset || 0) / 1000; }

  start() {
    getCtx();
    const lead = 2.0;
    const from = (this.practice?.start || 0);
    this.player.play(from - lead * this.rate, 0.1, this.rate);
    this.state = 'playing';
    this.loop();
  }

  pause() {
    if (this.state !== 'playing') return;
    this.player.pause();
    this.state = 'paused';
    // 누르고 있던 것 해제
    this.laneHeld = [0, 0, 0, 0, 0, 0];
    this.pointers.clear();
    this.onPauseChange(true);
  }
  resume() {
    if (this.state !== 'paused') return;
    const back = 1.0 * this.rate;
    const pos = Math.max(-2, this.player.pausedAt - back);
    // 되감은 구간의 홀드는 이어서 누를 수 있게 둠
    this.player.pausedAt = pos;
    this.player.resume(0.05);
    this.state = 'playing';
    this.resumeAt = this.now() + back;
    this.onPauseChange(false);
  }

  // ---------- 입력 ----------
  keyDown(e) {
    if (e.code === 'Escape' || e.code === 'Space' && this.state === 'paused') {
      e.preventDefault();
      if (this.state === 'playing') this.pause(); else if (this.state === 'paused' && e.code === 'Space') this.resume();
      return;
    }
    const lane = this.s.keys.indexOf(e.code);
    if (lane < 0) return;
    e.preventDefault();
    if (e.repeat || this.state !== 'playing' || this.auto) return;
    this.press(lane, this.evTime(e), 'key');
  }
  keyUp(e) {
    const lane = this.s.keys.indexOf(e.code);
    if (lane < 0) return;
    e.preventDefault();
    if (this.state !== 'playing' || this.auto) return;
    this.release(lane, this.evTime(e));
  }
  laneAt(x, y) {
    const z = (this.judgeY - this.horizonY) / Math.max(1, (y - this.horizonY));
    const lx = (x - this.cx) * z / this.laneW + 3;
    if (lx < -0.6 || lx > 6.6) return -1;
    return clamp(Math.floor(lx), 0, 5);
  }
  pointerDown(e) {
    if (this.state !== 'playing' || this.auto) return;
    if (e.target !== this.canvas) return;
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < this.H * 0.25) return;
    const lane = this.laneAt(x, Math.max(y, this.judgeY * 0.7));
    if (lane < 0) return;
    try { this.canvas.setPointerCapture(e.pointerId); } catch (_) {}
    this.pointers.set(e.pointerId, { lane, x, y, t: this.evTime(e) });
    this.press(lane, this.evTime(e), 'pointer', e.pointerId);
  }
  pointerMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    // 플릭 확인
    const dist = Math.hypot(x - p.x, y - p.y);
    if (dist > 18) {
      for (const pf of this.pendingFlicks) if (pf.pid === e.pointerId && !pf.done) this._finishFlick(pf, true);
    }
    // 레인 이동 (홀드 중 미끄러지기)
    const lane = this.laneAt(x, Math.max(y, this.judgeY * 0.7));
    if (lane >= 0 && lane !== p.lane) {
      this.laneHeld[p.lane] = Math.max(0, this.laneHeld[p.lane] - 1);
      const holdMoving = this.notes.find(n => n.holding === 'p' + e.pointerId);
      this.laneHeld[lane]++;
      p.lane = lane;
      if (holdMoving) holdMoving.holdLane = lane;
    }
  }
  pointerUp(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    const t = this.evTime(e);
    for (const pf of this.pendingFlicks) if (pf.pid === e.pointerId && !pf.done) this._finishFlick(pf, false);
    this.release(p.lane, t, 'p' + e.pointerId);
  }

  _findNote(lane, t) {
    const arr = this.laneNotes[lane];
    let i = this.laneIdx[lane];
    while (i < arr.length && (arr[i].j || arr[i].skip)) i++;
    this.laneIdx[lane] = i;
    let best = null;
    for (let k = i; k < arr.length && k < i + 6; k++) {
      const n = arr[k];
      if (n.j || n.skip) continue;
      const dt = t - n.t;
      if (dt < -this.win.bad) break;
      if (Math.abs(dt) <= this.win.bad) { if (!best || Math.abs(dt) < Math.abs(t - best.t)) best = n; if (dt < 0) break; }
    }
    return best;
  }

  press(lane, t, src, pid) {
    this.laneHeld[lane]++;
    this.laneFlash[lane] = 1;
    const n = this._findNote(lane, t);
    if (!n) return;
    const dt = t - n.t;
    if (n.type === 'flick' && src === 'pointer' && this.s.touchFlick !== false) {
      n.j = 'pending';
      const pf = { note: n, dt, pid, done: false, t };
      this.pendingFlicks.push(pf);
      setTimeout(() => { if (!pf.done) this._finishFlick(pf, false); }, 220);
      return;
    }
    this._judgeHead(n, dt);
    if (n.type === 'hold') { n.holding = src === 'pointer' ? 'p' + pid : 'k'; n.holdLane = lane; }
  }

  _finishFlick(pf, flicked) {
    pf.done = true;
    const n = pf.note;
    n.j = null;
    let j = this._grade(pf.dt);
    if (j === 'great' && this._skillAt('judge', n.t)) j = 'perfect';
    if (!flicked && (j === 'perfect' || j === 'great')) j = 'good';
    this._apply(n, j, pf.dt, false);
    this.pendingFlicks = this.pendingFlicks.filter(x => !x.done);
  }

  release(lane, t, srcKey) {
    this.laneHeld[lane] = Math.max(0, this.laneHeld[lane] - 1);
    for (const n of this.notes) {
      if (n.type !== 'hold' || !n.holding || n.tj) continue;
      if (srcKey) { if (n.holding !== srcKey) continue; }
      else {
        if (n.holding !== 'k') continue;
        if (n.w > 1 || n.to != null) {
          if (!this._inRange(n, lane, t)) continue;
          if (this._covered(n, t)) continue;
        } else {
          if (n.holdLane !== lane) continue;
          if (this.laneHeld[lane] > 0) continue;
        }
      }
      this._judgeTail(n, t);
    }
  }

  // 롱노트 끝 판정 (조금 일찍 떼도 괜찮게 넉넉히 봐줘요)
  _judgeTail(n, t) {
    n.holding = false;
    const remain = n.end - t;
    let j;
    if (remain <= this.win.great) j = 'perfect';
    else if (remain <= this.win.bad * 1.6) j = 'great';
    else if (remain <= Math.max(0.35, this.win.bad * 2.5)) j = 'good';
    else j = 'miss';
    this._apply(n, j, 0, true);
    n.releasedAt = t;
  }
  // 슬라이드는 시간에 따라 옆으로 움직여요 (왼쪽 끝 레인 위치, 소수)
  nPos(n, t) {
    if (n.to == null) return n.lane;
    const f = clamp((t - n.t) / Math.max(0.001, n.end - n.t), 0, 1);
    const e = f * f * (3 - 2 * f); // 부드럽게
    return n.lane + (n.to - n.lane) * e;
  }
  // 누르는 중인 롱노트의 지금 위치
  holdPos(n, t) {
    if (n.to != null) return this.nPos(n, t);
    if (n.w > 1) return n.lane;
    return n.holdLane ?? n.lane;
  }
  _inRange(n, l, t) { const p = this.nPos(n, t); return l + 1 > p - 0.7 && l < p + n.w + 0.7; }
  _covered(n, t) { for (let l = 0; l < 6; l++) if (this.laneHeld[l] > 0 && this._inRange(n, l, t)) return true; return false; }

  _grade(dt) {
    const a = Math.abs(dt);
    if (a <= this.win.perfect) return 'perfect';
    if (a <= this.win.great) return 'great';
    if (a <= this.win.good) return 'good';
    if (a <= this.win.bad) return 'bad';
    return 'miss';
  }

  _judgeHead(n, dt) {
    let j = this._grade(dt);
    if (j === 'great' && this._skillAt('judge', n.t)) j = 'perfect'; // 판정 도움 스킬
    this._apply(n, j, dt, false);
  }

  _apply(n, j, dt, isTail) {
    if (isTail) n.tj = j; else n.j = j;
    this.counts[j]++;
    this.judged++;
    const w = n.crit ? 2 : 1;
    this.score += 1e6 * w * MULT[j] / this.totalWeight;
    const sk = MULT[j] > 0 ? this._skillAt('score', isTail ? (n.end || n.t) : n.t) : null;
    if (sk) { const b = 1e6 * w * MULT[j] / this.totalWeight * (sk.value.pct || 0) / 100; this.score += b; this.skillBonus += b; }
    if (j === 'perfect' || j === 'great') {
      this.combo++; this.maxCombo = Math.max(this.maxCombo, this.combo - this.comboBase); this.chainMax = Math.max(this.chainMax, this.combo); this.comboPop = 1;
      this._checkMilestone();
      if (this.combo % 50 === 0) this.pfx.jump = performance.now();
    } else {
      if (this.combo >= 20) this.pfx.sad = performance.now();
      this.combo = 0; this.comboBase = 0;
    }
    if (j !== 'miss' && !isTail && j !== 'perfect') { if (dt < 0) this.fast++; else this.late++; }
    if (j !== 'miss' && !isTail) this.hitErrors.push(dt);
    this.life = clamp(this.life + LIFE_DELTA[j] * (isTail && j === 'miss' ? 0.5 : 1), 0, 1000);
    if (this.life <= 0 && this.s.gameOver && !this.auto && !this.practice) this.failed = true;
    this.popup = { j, t: performance.now(), fl: j !== 'perfect' && j !== 'miss' && !isTail ? (dt < 0 ? 'FAST' : 'LATE') : '' };
    if (j !== 'miss') {
      const lane = n.type === 'hold' && isTail ? (n.to != null ? n.to : n.w > 1 ? n.lane : (n.holdLane ?? n.lane)) : n.lane;
      for (let l = Math.round(lane); l < Math.round(lane) + (n.w || 1) && l < 6; l++) this.laneFlash[l] = 1;
      this._bw = n.w || 1;
      this._burst(lane + ((n.w || 1) - 1) / 2, n.crit ? '#ffd54a' : n.type === 'flick' ? '#ff5fb8' : n.type === 'hold' ? '#5dff9b' : '#7ff0ff', j === 'perfect' ? 1 : 0.7, n.type === 'flick');
      if (this.s.hitSound) playHit(n.crit ? 'crit' : n.type === 'flick' && !isTail ? 'flick' : 'tap');
    }
  }

  _checkMilestone() {
    if (this.combo > 0 && this.combo % 100 === 0) this.milestone = { n: this.combo, t: performance.now() };
  }

  _beatPulse(now) {
    const b = this.beats;
    if (!b || !b.length) return 0;
    if (this.beatI >= b.length || b[this.beatI] > now) this.beatI = 0;
    while (this.beatI + 1 < b.length && b[this.beatI + 1] <= now) this.beatI++;
    const dt = now - b[this.beatI];
    if (dt < 0 || dt > 0.5) return 0;
    const down = ((this.beatI - (this.song.downPhase || 0)) % 4 + 4) % 4 === 0;
    return Math.exp(-dt * 7) * (down ? 1 : 0.55);
  }

  _burst(lane, color, power, up) {
    const [x, y] = this.proj(lane + 0.5, 1);
    const q = this.s.effects ?? 2;
    if (q === 0) return;
    this.fx.push({ kind: 'ring', x, y, color, t: 0, life: 0.35, r: this.laneW * 0.5 * Math.pow(this._bw || 1, 0.8) });
    if (this.deep) this.fx.push({ kind: 'col', x, y, color, t: 0, life: 0.28, w: this.laneW * 0.9 * (this._bw || 1), h: this.H * 0.32 * power });
    this._bw = 1;
    const cnt = q === 1 ? 4 : 10;
    for (let i = 0; i < cnt; i++) {
      const a = up ? (-Math.PI / 2 + (Math.random() - 0.5) * 0.9) : (Math.random() * Math.PI * 2);
      const sp = (up ? 900 : 380) * (0.4 + Math.random() * 0.8) * power;
      this.fx.push({ kind: 'p', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (up ? 0 : 160), color, t: 0, life: 0.4 + Math.random() * 0.25, size: 2 + Math.random() * 3 });
    }
  }

  // ---------- 진행 ----------
  update(now) {
    const bad = this.win.bad;
    for (const sk of this.skills) {
      if (sk.done || now < sk.at) continue;
      sk.done = true; sk.until = now + (sk.value.dur || 0);
      if (sk.skill === 'heal') this.life = clamp(this.life + (sk.value.amount || 0), 0, 1000);
      this.skillBanner = { sk, t: performance.now() };
    }
    if (!this.auto && !this.practice && this.state === 'playing') {
      while (now >= this.paceNext && this.paceRec.length < 1200) { this.paceRec.push(Math.round(this.score)); this.paceNext += 2; }
    }
    for (const n of this.notes) {
      if (n.t > now + 0.2) break;
      if (n.skip) continue;
      if (this.auto) {
        if (!n.j && now >= n.t) {
          this._apply(n, 'perfect', 0, false);
          this.laneFlash[n.lane] = 1;
          if (n.type === 'hold') { n.holding = 'auto'; n.holdLane = n.lane; }
        }
      }
      if (!n.j && now - n.t > bad) {
        this._apply(n, 'miss', 0, false);
        if (n.type === 'hold') this._apply(n, 'miss', 0, true);
      }
      if (n.type === 'hold' && n.holding && !n.tj && n.ticks) {
        while (n.ti < n.ticks.length && n.ticks[n.ti] <= now) {
          n.ti++; this.tickHits++;
          this.combo++; this.maxCombo = Math.max(this.maxCombo, this.combo - this.comboBase); this.chainMax = Math.max(this.chainMax, this.combo); this.comboPop = Math.max(this.comboPop, 0.5);
          this._checkMilestone();
        }
      }
      // 슬라이드와 넓은 롱노트: 손가락이나 키가 범위를 벗어나 0.3초가 지나면 뗀 것으로 봐요
      if (n.type === 'hold' && n.holding && n.holding !== 'auto' && !n.tj && (n.to != null || n.w > 1) && now < n.end) {
        let ok;
        if (typeof n.holding === 'string' && n.holding[0] === 'p') { const pt = this.pointers.get(Number(n.holding.slice(1))); ok = !!pt && this._inRange(n, pt.lane, now); }
        else ok = this._covered(n, now);
        if (ok) n.offSince = null;
        else if (n.offSince == null) n.offSince = now;
        else if (now - n.offSince > 0.3) this._judgeTail(n, n.offSince);
      }
      if (n.type === 'hold' && n.holding && !n.tj && now >= n.end) {
        n.holding = false;
        this._apply(n, 'perfect', 0, true);
      }
    }
    // 홀드 중 레인 빛
    for (const n of this.notes) {
      if (n.t > now) break;
      if (n.holding) {
        const hp = Math.round(this.holdPos(n, now));
        for (let l = hp; l < hp + (n.w || 1) && l < 6; l++) this.laneFlash[l] = Math.max(this.laneFlash[l], 0.7);
        if (Math.random() < 0.3 * (n.w || 1) && (this.s.effects ?? 2) > 1) this._sparkHold(n, now);
      }
    }
    while (this.drawStart < this.notes.length) {
      const n = this.notes[this.drawStart];
      const doneT = (n.end || n.t) + 0.3;
      if ((n.j || n.skip) && (n.type !== 'hold' || n.tj || n.skip) && now > doneT) this.drawStart++;
      else break;
    }
  }

  _sparkHold(n, now) {
    const [x, y] = this.proj(this.holdPos(n, now ?? n.t) + 0.2 + Math.random() * ((n.w || 1) - 0.4), 1);
    this.fx.push({ kind: 'p', x, y, vx: (Math.random() - 0.5) * 60, vy: -200 - Math.random() * 200, color: n.crit ? '#ffd54a' : '#7dffae', t: 0, life: 0.35, size: 2 + Math.random() * 2 });
  }

  loop() {
    if (this.state === 'dead') return;
    this.raf = requestAnimationFrame(() => this.loop());
    const now = this.now();
    if (this.state === 'playing') {
      this.update(now);
      const endAt = Math.min(this.buffer.duration, this.lastTime + 2.2);
      const allDone = this.judged >= this.totalCount;
      if (this.practice?.loop && this.onLoop && ((allDone && now > this.lastTime + 1.2) || now > endAt + 1)) { this.state = 'ended'; this.player.fadeOut(0.4); const cb = this.onLoop, counts = { ...this.counts }; setTimeout(() => { if (this.state === 'ended') cb({ counts }); }, 450); return; }
      if (this.failed || (allDone && now > this.lastTime + 1.2) || now > endAt + 1) this.finish();
    }
    this.draw(now);
  }

  finish() {
    if (this.state === 'ended') return;
    this.state = 'ended';
    // 음악은 살짝 줄이면서 정지
    if (this.failed) this.player.stop(); else this.player.fadeOut(this.song?.endAt ? 1.2 : 0.6);
    const errs = this.hitErrors;
    const meanErr = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0;
    const res = {
      score: Math.round(this.score), counts: { ...this.counts }, maxCombo: this.maxCombo,
      total: this.totalCount, fast: this.fast, late: this.late, life: this.life, failed: this.failed,
      fc: !this.failed && this.counts.good === 0 && this.counts.bad === 0 && this.counts.miss === 0 && this.judged >= this.totalCount,
      ap: !this.failed && this.counts.perfect === this.totalCount && this.totalCount > 0,
      meanErrMs: Math.round(meanErr * 1000), auto: this.auto, practice: !!this.practice,
      errs: errs.map(e => Math.round(e * 1000)), win: this.win,
      pace: this.auto || this.practice ? null : [...this.paceRec, Math.round(this.score)],
      skillBonus: Math.round(this.skillBonus || 0),
      endCombo: this.combo, chainMax: this.chainMax, comboTotal: this.totalCount + this.totalTicks, playedSec: Math.max(0, Math.min(this.now(), this.lastTime) - (this.practice?.start || 0)),
    };
    let wait = 900;
    if (!this.failed && !this.practice && (res.ap || res.fc)) {
      this.banner = { text: res.ap ? 'ALL PERFECT' : 'FULL COMBO', ap: res.ap, t: performance.now() };
      wait = 2100;
    }
    setTimeout(() => this.onEnd(res), wait);
  }

  // ---------- 그리기 ----------
  draw(now) {
    const g = this.c2, W = this.W, H = this.H;
    g.clearRect(0, 0, W, H);
    this._nowForDraw = now;
    this._drawBg(g, now);
    if (this.deep && (this.s.effects ?? 2) > 0) this._drawBeams(g, now);
    this._drawBoard(g);
    this._drawNotes(g, now);
    this._drawCover(g);
    this._drawFx(g);
    this._drawPartner(g, now);
    this._drawHud(g, now);
  }

  _drawBg(g, now) {
    const W = this.W, H = this.H;
    if (this.bgImage) {
      const img = this.bgImage;
      const s = Math.max(W / img.width, H / img.height);
      g.drawImage(img, (W - img.width * s) / 2, (H - img.height * s) / 2, img.width * s, img.height * s);
      g.fillStyle = `rgba(6,8,24,${this.s.bgDim ?? 0.6})`;
      g.fillRect(0, 0, W, H);
    } else if (this.s.bgStyle !== 'stars' && !this.pixelFail && this._drawPixel(g, W, H, now)) {
      // 도트 풍경을 그렸어요
    } else {
      const hue = this.song.hue ?? 220;
      const gr = g.createLinearGradient(0, 0, 0, H);
      gr.addColorStop(0, `hsl(${hue},55%,14%)`);
      gr.addColorStop(1, `hsl(${(hue + 40) % 360},60%,6%)`);
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
      // 반짝이는 점
      g.fillStyle = 'rgba(255,255,255,0.5)';
      for (let i = 0; i < 40; i++) {
        const x = (i * 97.3 % 1) * W, y = ((i * 53.7 + now * 0.02 * (1 + i % 3)) % 1) * H;
        const a = 0.3 + 0.3 * Math.sin(now * 2 + i);
        g.globalAlpha = a; g.fillRect((x + i * 131) % W, y, 2, 2);
      }
      g.globalAlpha = 1;
    }
  }

  // 도트 풍경 + 내 도트 친구들 (그릴 수 없는 브라우저면 예전 배경으로)
  _drawPixel(g, W, H, now) {
    try {
      const beat = (this.s.beatPulse === false || this.state !== 'playing') ? 0 : this._beatPulse(now);
      this.pixel.draw(g, W, H, now, { scene: this.song.scene || this.s.bgScene || 'auto', hue: this.song.hue ?? 200, seed: (this.song.hue ?? 7) + 11, beat });
      const hop = this.pfx?.jump ? clamp(1 - (performance.now() - this.pfx.jump) / 500, 0, 1) : 0;
      const [bl] = this.proj(-0.4, 1), [br] = this.proj(6.4, 1);
      this.pixel.drawFriends(g, W, H, now, this.friends, { beat, hop, boardL: bl, boardR: br });
      g.fillStyle = `rgba(6,8,24,${this.s.pixelDim ?? 0.35})`;
      g.fillRect(0, 0, W, H);
      return true;
    } catch (e) { this.pixelFail = true; return false; }
  }

  // 무대 조명: 아래 양쪽에서 위로 퍼지는 빛, 박자에 맞춰 살짝 밝아져요
  _drawBeams(g, now) {
    const W = this.W, H = this.H;
    const pulse = (this.s.beatPulse === false || this.state !== 'playing') ? 0 : this._beatPulse(now);
    g.save();
    g.globalCompositeOperation = 'lighter';
    const beams = [[0.02, 0.3, '120,200,255'], [0.98, 0.7, '255,120,210'], [0.18, 0.42, '170,140,255'], [0.82, 0.58, '170,140,255']];
    beams.forEach(([fx, tx, rgb], i) => {
      const sway = Math.sin(now * 0.6 + i * 1.7) * W * 0.04;
      const x0 = W * fx, y0 = H * 1.02, x1 = W * tx + sway, y1 = -H * 0.05, w = W * 0.05;
      const gr = g.createLinearGradient(x0, y0, x1, y1);
      const a = (i < 2 ? 0.16 : 0.08) * (1 + pulse * 0.8);
      gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr;
      g.beginPath(); g.moveTo(x0 - w * 0.2, y0); g.lineTo(x0 + w * 0.2, y0); g.lineTo(x1 + w, y1); g.lineTo(x1 - w, y1); g.closePath(); g.fill();
    });
    g.restore();
  }

  _drawBoard(g) {
    const zTop = this.zFar * 1.02, zBot = 0.82;
    const [x0, y0] = this.proj(0, zTop), [x1] = this.proj(6, zTop);
    const [x2, y2] = this.proj(6, zBot), [x3] = this.proj(0, zBot);
    const op = this.s.laneOpacity ?? 0.75;
    const gr = g.createLinearGradient(0, y0, 0, y2);
    gr.addColorStop(0, `rgba(10,12,30,${op * 0.2})`);
    gr.addColorStop(0.6, `rgba(14,16,40,${op * 0.85})`);
    gr.addColorStop(1, `rgba(14,16,40,${op})`);
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y0); g.lineTo(x2, y2); g.lineTo(x3, y2); g.closePath(); g.fill();
    // 레인 빛
    for (let l = 0; l < 6; l++) {
      const f = this.laneFlash[l];
      if (f > 0.01) {
        const [a, ay] = this.proj(l, this.zFar * 0.55), [b] = this.proj(l + 1, this.zFar * 0.55);
        const [c, cy] = this.proj(l + 1, 1), [d] = this.proj(l, 1);
        const lg = g.createLinearGradient(0, ay, 0, cy);
        lg.addColorStop(0, 'rgba(120,220,255,0)');
        lg.addColorStop(1, `rgba(150,230,255,${0.45 * f})`);
        g.fillStyle = lg;
        g.beginPath(); g.moveTo(a, ay); g.lineTo(b, ay); g.lineTo(c, cy); g.lineTo(d, cy); g.closePath(); g.fill();
        this.laneFlash[l] = this.laneHeld[l] > 0 ? Math.max(0.55, f * 0.9) : f * 0.86;
      }
    }
    // 레인 선
    g.lineWidth = 1;
    for (let l = 0; l <= 6; l++) {
      const [a, ay] = this.proj(l, zTop), [b, by] = this.proj(l, zBot);
      g.strokeStyle = (l === 0 || l === 6) ? 'rgba(160,200,255,0.55)' : l === 3 ? 'rgba(160,200,255,0.32)' : 'rgba(160,200,255,0.16)';
      g.beginPath(); g.moveTo(a, ay); g.lineTo(b, by); g.stroke();
    }
    // 판정 띠: 레인보다 조금 넓게, 판정선을 감싸는 반투명 띠
    if (this.deep) {
      const [ba, bay] = this.proj(-0.35, 1.06), [bb] = this.proj(6.35, 1.06);
      const [bc, bcy] = this.proj(6.35, 0.95), [bd] = this.proj(-0.35, 0.95);
      const bg2 = g.createLinearGradient(ba, 0, bb, 0);
      bg2.addColorStop(0, 'rgba(255,110,200,0.0)'); bg2.addColorStop(0.12, 'rgba(255,110,200,0.22)');
      bg2.addColorStop(0.5, 'rgba(40,30,90,0.55)');
      bg2.addColorStop(0.88, 'rgba(110,200,255,0.22)'); bg2.addColorStop(1, 'rgba(110,200,255,0.0)');
      g.fillStyle = bg2;
      g.beginPath(); g.moveTo(ba, bay); g.lineTo(bb, bay); g.lineTo(bc, bcy); g.lineTo(bd, bcy); g.closePath(); g.fill();
      g.strokeStyle = 'rgba(200,170,255,0.45)'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(ba, bay); g.lineTo(bb, bay); g.moveTo(bd, bcy); g.lineTo(bc, bcy); g.stroke();
    }
    // 판정선
    const [jl, jy] = this.proj(-0.05, 1), [jr] = this.proj(6.05, 1);
    const pulse = (this.s.beatPulse === false || this.state !== 'playing') ? 0 : this._beatPulse(this._nowForDraw ?? 0);
    g.save();
    g.shadowColor = '#8fe9ff'; g.shadowBlur = 14 + pulse * 18;
    g.strokeStyle = '#e9fbff'; g.lineWidth = 3 + pulse * 2.5;
    g.beginPath(); g.moveTo(jl, jy); g.lineTo(jr, jy); g.stroke();
    g.restore();
    if (pulse > 0.02) {
      const [el, ey] = this.proj(-0.05, 1), [er] = this.proj(6.05, 1);
      const [, ty] = this.proj(3, 1.6);
      const grd = g.createLinearGradient(0, ey, 0, ty);
      grd.addColorStop(0, `rgba(143,233,255,${0.16 * pulse})`); grd.addColorStop(1, 'rgba(143,233,255,0)');
      g.fillStyle = grd;
      const [tl] = this.proj(-0.05, 1.6), [tr] = this.proj(6.05, 1.6);
      g.beginPath(); g.moveTo(el, ey); g.lineTo(er, ey); g.lineTo(tr, ty); g.lineTo(tl, ty); g.closePath(); g.fill();
    }
    // 키 표시
    if (this.s.showKeys !== false) {
      g.font = `600 ${Math.round(this.laneW * 0.2)}px system-ui, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (let l = 0; l < 6; l++) {
        const [kx, ky] = this.proj(l + 0.5, 0.93);
        g.fillStyle = this.laneHeld[l] ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.35)';
        g.fillText(keyLabel(this.s.keys[l]), kx, ky);
      }
    }
  }

  _noteShape(g, lane, z, colA, colB, alpha, flick, crit, hold, w = 1, dir = 0) {
    const pad = 0.05;
    const [xl, y] = this.proj(lane + pad, z), [xr] = this.proj(lane + (w || 1) - pad, z);
    const h = Math.max(4, this.laneW * 0.26 * (this.s.noteSize || 1) / z);
    g.globalAlpha = alpha;
    const gr = g.createLinearGradient(0, y - h / 2, 0, y + h / 2);
    gr.addColorStop(0, colA); gr.addColorStop(1, colB);
    g.fillStyle = gr;
    roundRect(g, xl, y - h / 2, xr - xl, h, h * 0.45);
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = Math.max(1, 2 / z);
    g.stroke();
    // 가운데 줄
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.fillRect(xl + (xr - xl) * 0.2, y - h * 0.08, (xr - xl) * 0.6, Math.max(1, h * 0.16));
    // 색 구분 쉽게: 모양으로도 알아보게 표시를 더해요 (홀드는 양쪽 막대, 크리티컬은 테두리 두껍게)
    if (this.s.notePalette === 'clear') {
      g.fillStyle = 'rgba(20,20,40,0.85)';
      if (hold) { const bw = Math.max(2, (xr - xl) * 0.06); g.fillRect(xl + (xr - xl) * 0.08, y - h * 0.32, bw, h * 0.64); g.fillRect(xr - (xr - xl) * 0.08 - bw, y - h * 0.32, bw, h * 0.64); }
      if (crit) { g.strokeStyle = 'rgba(20,20,40,0.9)'; g.lineWidth = Math.max(2, 3.5 / z); roundRect(g, xl, y - h / 2, xr - xl, h, h * 0.45); g.stroke(); }
    }
    if (flick) {
      const cx = (xl + xr) / 2, aw = Math.min((xr - xl) * 0.32, this.laneW * 0.32 / z), ah = h * 1.3;
      g.fillStyle = crit ? '#ffe680' : '#ff8fd0';
      // 방향이 있는 플릭은 화살표가 그쪽으로 기울어요
      const tipX = cx + (dir || 0) * aw * 1.4, baseY = y - h / 2 - ah * 0.15;
      g.beginPath(); g.moveTo(tipX, y - h / 2 - ah); g.lineTo(cx + aw - (dir || 0) * aw * 0.3, baseY); g.lineTo(cx - aw - (dir || 0) * aw * 0.3, baseY); g.closePath(); g.fill();
      g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, 1.5 / z); g.stroke();
    }
    g.globalAlpha = 1;
  }

  // 노트 색: 기본, 또는 색 구분이 쉬운 색 (파랑·주황·자주·노랑)
  _noteCols(n) {
    const clear = this.s.notePalette === 'clear';
    if (n.crit) return clear ? ['#fffbd0', '#f5c400'] : ['#fff2a6', '#ffb300'];
    if (n.type === 'flick') return clear ? ['#f3c6ff', '#b0219f'] : ['#ffb3e1', '#ff2e93'];
    if (n.type === 'hold') return clear ? ['#ffd9b0', '#ff7a00'] : ['#c8ffd9', '#22c766'];
    return clear ? ['#cfe0ff', '#1f5bff'] : ['#bff7ff', '#1fb4f0'];
  }

  _drawNotes(g, now) {
    const ap = this.approach;
    const fadeZ = this.zFar;
    const alphaOf = (z) => clamp((fadeZ - z) / (this.K * 0.12), 0, 1);
    // 홀드 몸통 먼저
    for (let i = this.drawStart; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.t - now > ap * 1.05) break;
      if (n.type !== 'hold' || n.skip) continue;
      if (n.tj && n.tj !== 'miss') continue;
      const nw = n.w || 1;
      const lane = n.holding ? this.holdPos(n, now) : n.lane;
      const posAt = (t) => n.to != null ? this.nPos(n, t) : lane;
      const headT = n.holding ? Math.max(now, n.t) : n.t;
      let zh = this.zOf(headT - now), zt = this.zOf(n.end - now);
      if (zt <= 0.82) continue;
      zh = Math.max(zh, 0.82); zt = Math.min(zt, fadeZ);
      if (zh >= fadeZ) continue;
      // 화면에 보이는 시간 구간을 잘게 나눠 띠 모양 만들기
      const tOfZ = (z) => now + (z - 1) / this.K * ap;
      const tA = Math.max(headT, tOfZ(0.82)), tB = Math.min(n.end, tOfZ(fadeZ));
      const segs = n.to != null ? 14 : 1;
      const L = [], Rr = [];
      for (let k = 0; k <= segs; k++) {
        const tt = tA + (tB - tA) * k / segs, z = clamp(this.zOf(tt - now), 0.82, fadeZ), ps = posAt(tt);
        L.push(this.proj(ps + 0.12, z)); Rr.push(this.proj(ps + nw - 0.12, z));
      }
      const missed = n.j === 'miss' || n.tj === 'miss';
      const clearP = this.s.notePalette === 'clear';
      const col = missed ? 'rgba(140,140,150,0.35)' : n.crit ? 'rgba(255,210,80,0.5)' : clearP ? 'rgba(255,140,30,0.45)' : 'rgba(90,255,160,0.45)';
      g.fillStyle = col;
      g.beginPath(); g.moveTo(L[0][0], L[0][1]);
      for (const q of L) g.lineTo(q[0], q[1]);
      for (let k = Rr.length - 1; k >= 0; k--) g.lineTo(Rr[k][0], Rr[k][1]);
      g.closePath(); g.fill();
      g.strokeStyle = missed ? 'rgba(200,200,210,0.4)' : n.crit ? 'rgba(255,240,180,0.8)' : clearP ? 'rgba(255,225,190,0.85)' : 'rgba(200,255,220,0.8)';
      g.lineWidth = 1.5;
      g.beginPath();
      L.forEach((q, k) => k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]));
      Rr.forEach((q, k) => k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]));
      g.stroke();
      // 중간 콤보 표시
      if (n.ticks && !missed) {
        g.fillStyle = n.crit ? 'rgba(255,250,215,0.9)' : 'rgba(235,255,242,0.9)';
        for (let k = n.ti || 0; k < n.ticks.length; k++) {
          const tt = n.ticks[k];
          if (tt <= headT) continue;
          const z = this.zOf(tt - now);
          if (z >= fadeZ) break;
          if (z < 0.82) continue;
          const [tx, ty] = this.proj(posAt(tt) + nw / 2, z);
          const r = this.laneW * 0.09 / z;
          g.globalAlpha = alphaOf(z);
          g.beginPath(); g.moveTo(tx, ty - r * 0.7); g.lineTo(tx + r, ty); g.lineTo(tx, ty + r * 0.7); g.lineTo(tx - r, ty); g.closePath(); g.fill();
        }
        g.globalAlpha = 1;
      }
      // 꼬리
      if (zt < fadeZ) { const [cA, cB] = missed ? ['#aaa', '#777'] : this._noteCols(n); this._noteShape(g, posAt(n.end), zt, cA, cB, alphaOf(zt) * 0.9, false, n.crit, !missed, nw); }
    }
    // 머리/일반 노트 (먼 것부터)
    let endI = this.drawStart;
    while (endI < this.notes.length && this.notes[endI].t - now <= ap * 1.05) endI++;
    for (let i = endI - 1; i >= this.drawStart; i--) {
      const n = this.notes[i];
      if (n.skip) continue;
      if (n.j && n.j !== 'pending') {
        if (n.type !== 'hold' || n.j === 'miss') {
          if (n.j === 'miss') {
            const z = this.zOf(n.t - now);
            if (z > 0.75) this._noteShape(g, n.lane, z, '#9a9aa5', '#5e5e6a', 0.45, n.type === 'flick', false, false, n.w, n.dir);
          }
          continue;
        }
        if (n.holding) { const [hA, hB] = this._noteCols(n); this._noteShape(g, this.holdPos(n, now), 1, hA, hB, 1, false, n.crit, true, n.w); }
        continue;
      }
      const z = this.zOf(n.t - now);
      if (z < 0.8 || z > fadeZ) continue;
      const [A, B] = this._noteCols(n);
      this._noteShape(g, n.lane, z, A, B, alphaOf(z), n.type === 'flick', n.crit, n.type === 'hold', n.w, n.dir);
    }
  }

  // 레인 가리개: 위쪽을 가려서 노트가 늦게 보이게 해요
  _drawCover(g) {
    const cov = clamp(this.s.laneCover || 0, 0, 70) / 100;
    if (cov <= 0) return;
    const zTop = this.zFar * 1.02;
    const [, yTop] = this.proj(0, zTop);
    const yC = yTop + cov * (this.judgeY - yTop);
    const zC = (this.judgeY - this.horizonY) / Math.max(1, yC - this.horizonY);
    const [x0, y0] = this.proj(-0.08, zTop), [x1] = this.proj(6.08, zTop);
    const [x2, y2] = this.proj(6.08, zC), [x3] = this.proj(-0.08, zC);
    const gr = g.createLinearGradient(0, y0, 0, y2);
    gr.addColorStop(0, 'rgb(8,10,28)'); gr.addColorStop(1, 'rgb(24,28,68)');
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y0); g.lineTo(x2, y2); g.lineTo(x3, y2); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(160,200,255,0.7)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(x3, y2); g.lineTo(x2, y2); g.stroke();
  }

  _drawFx(g) {
    const dt = 1 / 60;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const f of this.fx) {
      f.t += dt;
      const k = 1 - f.t / f.life;
      if (k <= 0) continue;
      if (f.kind === 'col') {
        const cg = g.createLinearGradient(0, f.y, 0, f.y - f.h);
        cg.addColorStop(0, f.color); cg.addColorStop(1, 'rgba(0,0,0,0)');
        g.globalAlpha = k * 0.55; g.fillStyle = cg;
        const ww = f.w * (0.6 + 0.4 * k);
        g.fillRect(f.x - ww / 2, f.y - f.h, ww, f.h);
      } else if (f.kind === 'ring') {
        g.strokeStyle = f.color; g.globalAlpha = k; g.lineWidth = 3;
        g.beginPath(); g.ellipse(f.x, f.y, f.r * (1 + (1 - k) * 1.2), f.r * 0.35 * (1 + (1 - k) * 1.2), 0, 0, Math.PI * 2); g.stroke();
      } else {
        f.x += f.vx * dt; f.y += f.vy * dt; f.vy += 900 * dt;
        g.fillStyle = f.color; g.globalAlpha = k;
        g.fillRect(f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
      }
    }
    g.restore();
    this.fx = this.fx.filter(f => f.t < f.life);
    if (this.fx.length > 400) this.fx.splice(0, this.fx.length - 400);
  }

  // 파트너: 박자에 맞춰 통통, 콤보 50마다 점프, 콤보가 끊기면 시무룩
  _drawPartner(g, now) {
    const img = this.partner;
    if (!img || !img.width) return;
    const W = this.W, H = this.H, portrait = H > W;
    const size = portrait ? Math.min(W * 0.2, 86) : Math.min(H * 0.24, W * 0.16);
    const ar = img.width / img.height;
    const w = ar >= 1 ? size : size * ar, h = ar >= 1 ? size / ar : size;
    let cx, by;
    if (portrait) { cx = W - size * 0.62; by = 64 + size; }
    else {
      const [edge] = this.proj(0, 1);
      cx = Math.max(size * 0.7, Math.min(edge - size * 0.8, W * 0.12)); by = this.judgeY - 6;
    }
    const pulse = this.state === 'playing' ? this._beatPulse(now) : 0;
    const t = performance.now();
    const jk = clamp((t - this.pfx.jump) / 600, 0, 1), sk = clamp((t - this.pfx.sad) / 1200, 0, 1);
    const jump = jk < 1 ? Math.sin(jk * Math.PI) * size * 0.45 : 0;
    const sad = sk < 1 ? (1 - sk) : 0;
    const squash = 1 - pulse * 0.07;
    g.save();
    g.translate(cx, by - jump);
    // 그림자
    g.globalAlpha = 0.35; g.fillStyle = '#000';
    g.beginPath(); g.ellipse(0, jump + 2, w * 0.38 * (1 - jump / size * 0.5), w * 0.08, 0, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    g.rotate(sad * Math.sin(t / 60) * 0.08 + (jk < 1 ? Math.sin(jk * Math.PI * 2) * 0.12 : 0));
    g.scale(1 / squash, squash);
    if (sad > 0) g.globalAlpha = 1 - sad * 0.35;
    g.drawImage(img, -w / 2, -h, w, h);
    g.restore();
  }

  // 팀 아이콘 (켜진 스킬은 빛나요)과 스킬 알림
  _drawTeam(g, now, font) {
    const W = this.W, H = this.H, narrow = W < 640;
    const sz = narrow ? 26 : 34, gap = 6, n = this.skills.length;
    const totalW = n * sz + (n - 1) * gap;
    const x0 = narrow ? 16 : this.cx - totalW / 2, y0 = narrow ? 150 : 14;
    const COL = { score: '#ffd84a', heal: '#7dffae', judge: '#7fd8ff' };
    g.save();
    g.textBaseline = 'alphabetic';
    this.skills.forEach((sk, i) => {
      const x = x0 + i * (sz + gap), y = y0;
      const active = sk.done && now < sk.until;
      const used = sk.done && !active;
      g.globalAlpha = used ? 0.55 : 1;
      g.fillStyle = 'rgba(0,0,0,0.45)'; roundRect(g, x, y, sz, sz, 8); g.fill();
      if (active) { g.shadowColor = COL[sk.skill]; g.shadowBlur = 14; }
      g.strokeStyle = active ? COL[sk.skill] : i === 0 ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.3)';
      g.lineWidth = active ? 2.5 : 1.5; roundRect(g, x, y, sz, sz, 8); g.stroke();
      g.shadowBlur = 0;
      const img = sk.img;
      if (img && img.width) {
        g.imageSmoothingEnabled = false;
        const k = Math.min((sz - 6) / img.width, (sz - 6) / img.height);
        const dw = img.width * k, dh = img.height * k;
        const bob = active ? Math.abs(Math.sin(now * 8)) * 2 : 0;
        g.drawImage(img, x + (sz - dw) / 2, y + (sz - dh) / 2 - bob, dw, dh);
        g.imageSmoothingEnabled = true;
      }
      // 레벨
      g.font = `${narrow ? 9 : 10}px ${font}`; g.textAlign = 'right'; g.fillStyle = '#fff';
      g.fillText(`${sk.level || 1}`, x + sz - 2, y + sz - 2);
      // 스킬 시간 막대
      if (active && sk.value.dur) {
        const f = clamp((sk.until - now) / sk.value.dur, 0, 1);
        g.fillStyle = COL[sk.skill]; g.fillRect(x + 2, y + sz + 2, (sz - 4) * f, 3);
      }
      g.globalAlpha = 1;
    });
    // 스킬 알림
    const b = this.skillBanner;
    if (b) {
      const age = (performance.now() - b.t) / 1000;
      if (age < 1.6) {
        const sk = b.sk;
        const name = { score: '점수 업', heal: '회복', judge: '판정 도움' }[sk.skill] || '';
        const val = sk.skill === 'heal' ? ` +${sk.value.amount}` : sk.skill === 'score' ? ` +${sk.value.pct}%` : ` ${sk.value.dur}초`;
        const text = `${sk.name}의 ${name}${val}`;
        const fs = Math.round(Math.min(W, H) * (narrow ? 0.04 : 0.032));
        g.font = `${fs}px ${font}`;
        const tw = (g.measureText(text)?.width || text.length * fs * 0.6) + fs * 2.6;
        const by = narrow ? y0 + sz + 14 : y0 + sz + 12;
        const slide = age < 0.18 ? (1 - age / 0.18) * 30 : 0;
        g.globalAlpha = age > 1.3 ? (1.6 - age) / 0.3 : 1;
        g.fillStyle = 'rgba(10,10,30,0.7)'; roundRect(g, this.cx - tw / 2, by + slide, tw, fs * 1.7, fs * 0.6); g.fill();
        g.strokeStyle = COL[sk.skill]; g.lineWidth = 2; roundRect(g, this.cx - tw / 2, by + slide, tw, fs * 1.7, fs * 0.6); g.stroke();
        if (sk.img && sk.img.width) {
          g.imageSmoothingEnabled = false;
          const k = (fs * 1.4) / Math.max(sk.img.width, sk.img.height);
          g.drawImage(sk.img, this.cx - tw / 2 + fs * 0.4, by + slide + fs * 0.15, sk.img.width * k, sk.img.height * k);
          g.imageSmoothingEnabled = true;
        }
        g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillText(text, this.cx - tw / 2 + fs * 2.1, by + slide + fs * 0.85);
        g.globalAlpha = 1;
      } else this.skillBanner = null;
    }
    g.restore();
  }

  _drawHud(g, now) {
    const W = this.W, H = this.H;
    const font = "'Jua', 'Black Han Sans', system-ui, sans-serif";
    // 진행 바
    const dur = this.lastTime + 1 || 1;
    g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(0, 0, W, 4);
    g.fillStyle = '#ff5fae'; g.fillRect(0, 0, W * clamp(now / dur, 0, 1), 4);
    // 점수
    this.dispScore += (this.score - this.dispScore) * 0.25;
    const sx = 16, sy = 20;
    g.textAlign = 'left'; g.textBaseline = 'top';
    const showPace = this.paceRef && !this.auto && this.s.showPace !== false;
    g.fillStyle = 'rgba(0,0,0,0.35)'; roundRect(g, sx - 8, sy - 8, 230, showPace ? 86 : 68, 12); g.fill();
    g.fillStyle = '#ffd6f0'; g.font = `14px ${font}`; g.fillText('SCORE', sx, sy);
    g.fillStyle = '#fff'; g.font = `28px ${font}`;
    g.fillText(String(Math.round(this.dispScore)).padStart(7, '0'), sx + 52, sy - 6);
    const rk = rankOf(this.dispScore);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(sx, sy + 30, 200, 8);
    const gr = g.createLinearGradient(sx, 0, sx + 200, 0);
    gr.addColorStop(0, '#5ee7ff'); gr.addColorStop(1, '#ff5fae');
    g.fillStyle = gr; g.fillRect(sx, sy + 30, 200 * clamp(this.dispScore / 1e6, 0, 1), 8);
    // 랭크 눈금 (C, B, A, S): 게이지 위 작은 표시
    {
      g.textAlign = 'center'; g.font = `10px ${font}`;
      for (const [r, v] of [['C', 0.7], ['B', 0.8], ['A', 0.88], ['S', 0.93]]) {
        const tx = sx + 200 * v, got = this.dispScore >= v * 1e6;
        g.fillStyle = got ? '#ffe680' : 'rgba(255,255,255,0.45)';
        g.fillRect(tx - 0.5, sy + 28, 1.5, 12);
        g.fillText(r, tx, sy + 46);
      }
    }
    g.fillStyle = '#fff'; g.font = `16px ${font}`; g.textAlign = 'right'; g.fillText(rk, sx + 214, sy + 24);
    if (showPace) {
      const pr = this.paceRef, f = clamp(now / 2, 0, pr.length - 1), k = Math.floor(f);
      const ref = pr[k] + ((pr[Math.min(k + 1, pr.length - 1)] - pr[k]) * (f - k));
      const d = Math.round(this.dispScore - ref);
      g.textAlign = 'left'; g.font = `13px ${font}`;
      g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillText('최고 기록과', sx, sy + 56);
      g.fillStyle = d >= 0 ? '#7dffae' : '#ff8a9a';
      g.fillText(`${d >= 0 ? '+' : '-'}${Math.abs(d).toLocaleString()}`, sx + (g.measureText('최고 기록과 ')?.width || 70) + 4, sy + 56);
    }
    // 체력
    const narrow = W < 640;
    const lw = narrow ? 200 : Math.min(200, W * 0.3), lx = narrow ? sx : W - lw - 16 - 44, ly = narrow ? (showPace ? 114 : 96) : 20;
    g.fillStyle = 'rgba(0,0,0,0.35)'; roundRect(g, lx - 8, ly - 8, lw + 16, 34, 12); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(lx, ly + 4, lw, 10);
    g.fillStyle = this.life > 300 ? '#6dff9e' : '#ff6b6b'; g.fillRect(lx, ly + 4, lw * this.life / 1000, 10);
    g.fillStyle = '#fff'; g.font = `13px ${font}`; g.textAlign = 'left'; g.fillText(`체력 ${Math.round(this.life)}`, lx, ly - 4 + 20);
    // 콤보
    if (this.combo >= 2) {
      this.comboPop *= 0.85;
      const side = this.deep && !this.portrait;
      const cy = side ? H * 0.4 : H * (H > W * 1.1 ? 0.34 : 0.3);
      const ccx = side ? W * 0.85 : this.cx;
      const sz = Math.min(W, H) * (side ? 0.13 : 0.11) * (1 + this.comboPop * 0.18);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `${Math.round(sz * 0.28)}px ${font}`;
      g.fillStyle = 'rgba(255,230,250,0.85)';
      g.fillText(this.auto ? 'AUTO' : 'COMBO', ccx, cy - sz * 0.62);
      const cg = g.createLinearGradient(0, cy - sz / 2, 0, cy + sz / 2);
      cg.addColorStop(0, '#ffffff'); cg.addColorStop(1, this.counts.good + this.counts.bad + this.counts.miss === 0 ? '#ffd76a' : '#9fe8ff');
      g.fillStyle = cg; g.font = `${Math.round(sz)}px ${font}`;
      g.globalAlpha = 0.85;
      g.fillText(String(this.combo), ccx, cy);
      g.globalAlpha = 1;
    }
    // 100콤보마다 알림
    if (this.milestone) {
      const age = (performance.now() - this.milestone.t) / 1000;
      if (age < 1.1) {
        const side = this.deep && !this.portrait;
        const cy = side ? H * 0.4 : H * (H > W * 1.1 ? 0.34 : 0.3);
        const sz = Math.min(W, H) * 0.045;
        g.globalAlpha = age < 0.15 ? age / 0.15 : age > 0.8 ? (1.1 - age) / 0.3 : 1;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = `${Math.round(sz)}px ${font}`;
        g.fillStyle = '#ffe680';
        g.fillText(`${this.milestone.n} COMBO!`, side ? W * 0.85 : this.cx, cy + Math.min(W, H) * 0.17 - age * 20);
        g.globalAlpha = 1;
      } else this.milestone = null;
    }
    // 판정 글자
    if (this.popup) {
      const age = (performance.now() - this.popup.t) / 1000;
      if (age < 0.5) {
        const [c1, c2] = JCOLOR[this.popup.j];
        const py = this.deep ? this.judgeY - H * (this.portrait ? 0.17 : 0.2) : H * (H > W * 1.1 ? 0.45 : 0.43);
        const s = Math.min(W, H) * (this.deep ? 0.055 : 0.06) * (age < 0.06 ? 1.25 - age * 4 : 1);
        g.globalAlpha = age > 0.35 ? (0.5 - age) / 0.15 : 1;
        const jg = g.createLinearGradient(0, py - s / 2, 0, py + s / 2);
        jg.addColorStop(0, c1); jg.addColorStop(1, c2);
        g.fillStyle = jg; g.font = `${Math.round(s)}px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(JTEXT[this.popup.j], this.cx, py);
        if (this.popup.fl && this.s.showFastLate !== false) {
          g.font = `${Math.round(s * 0.42)}px ${font}`;
          g.fillStyle = this.popup.fl === 'FAST' ? '#7fd0ff' : '#ff9d7a';
          g.fillText(this.popup.fl, this.cx, py + s * 0.75);
        }
        g.globalAlpha = 1;
      }
    }
    // 파트너 팀과 스킬
    if (this.skills?.length) this._drawTeam(g, now, font);
    // 시작 전 카운트다운 / 이어하기
    if (now < (this.practice?.start || 0) && this.state === 'playing' && !this.resumeAt) {
      const left = (this.practice?.start || 0) - now;
      g.globalAlpha = clamp(left / 0.4, 0, 1);
      g.fillStyle = 'rgba(8,8,30,0.55)'; roundRect(g, this.cx - Math.min(W * 0.42, 340), H * 0.36, Math.min(W * 0.84, 680), H * 0.2, 18); g.fill();
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#fff'; g.font = `${Math.round(Math.min(W, H) * 0.05)}px ${font}`;
      const title = String(this.song?.title || '');
      g.fillText(title.length > 22 ? title.slice(0, 21) + '…' : title, this.cx, H * 0.42);
      const dname = { easy: 'EASY', normal: 'NORMAL', hard: 'HARD', expert: 'EXPERT', master: 'MASTER' }[this.diff] || '';
      const dcol = { easy: '#5fd46a', normal: '#4aa8ff', hard: '#ffb12a', expert: '#ff4d6d', master: '#b24dff' }[this.diff] || '#fff';
      g.font = `${Math.round(Math.min(W, H) * 0.032)}px ${font}`;
      g.fillStyle = dcol;
      g.fillText(`${dname}${this.level != null ? ' ' + this.level : ''}${this.medleyInfo ? ` · 메들리 ${this.medleyInfo.i}/${this.medleyInfo.n}` : this.practice ? (this.practice.loop ? ` · 구간 반복 ${this.practice.n || 1}번째` : ' · 연습 모드') : this.auto ? ' · 자동 플레이' : ''}`, this.cx, H * 0.495);
      g.globalAlpha = 1;
    }
    if (this.resumeAt && now < this.resumeAt && this.state === 'playing') {
      g.fillStyle = '#fff'; g.font = `${Math.round(Math.min(W, H) * 0.09)}px ${font}`; g.textAlign = 'center';
      g.fillText(String(Math.ceil(this.resumeAt - now)), this.cx, H * 0.52);
    }
    if (this.banner) {
      const age = (performance.now() - this.banner.t) / 1000;
      const k = Math.min(1, age / 0.35);
      const sc = 0.6 + 0.4 * (1 - Math.pow(1 - k, 3));
      g.save();
      g.globalAlpha = Math.min(1, age * 4) * (age > 1.8 ? Math.max(0, (2.1 - age) / 0.3) : 1);
      g.fillStyle = 'rgba(10,8,40,0.45)'; g.fillRect(0, H * 0.36, W, H * 0.2);
      const fs = Math.min(W * 0.11, H * 0.12) * sc;
      g.font = `${Math.round(fs)}px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      const bg = g.createLinearGradient(this.cx - fs * 3, 0, this.cx + fs * 3, 0);
      if (this.banner.ap) { ['#ff7ad9', '#ffd84a', '#7fffd4', '#7fb8ff', '#d68bff'].forEach((c, i) => bg.addColorStop(i / 4, c)); }
      else { bg.addColorStop(0, '#ffe680'); bg.addColorStop(1, '#ffb13b'); }
      g.shadowColor = this.banner.ap ? '#ff9de6' : '#ffcc55'; g.shadowBlur = 24;
      g.fillStyle = bg; g.fillText(this.banner.text, this.cx, H * 0.46);
      g.restore();
    }
    if (this.failed) {
      g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#ff6b8a'; g.font = `${Math.round(Math.min(W, H) * 0.1)}px ${font}`; g.textAlign = 'center';
      g.fillText('체력이 다 떨어졌어요', this.cx, H * 0.45);
    }
  }
}

export function rankOf(score) {
  if (score >= 970000) return 'SS';
  if (score >= 930000) return 'S';
  if (score >= 880000) return 'A';
  if (score >= 800000) return 'B';
  if (score >= 700000) return 'C';
  return 'D';
}

export function keyLabel(code) {
  if (!code) return '?';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'N' + code.slice(6);
  const map = { Semicolon: ';', Comma: ',', Period: '.', Slash: '/', Quote: "'", BracketLeft: '[', BracketRight: ']', Space: '␣', ShiftLeft: 'LS', ShiftRight: 'RS', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Backslash: '\\', Minus: '-', Equal: '=' };
  return map[code] || code;
}

function roundRect(g, x, y, w, h, r) {
  r = Math.min(r, h / 2, w / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
