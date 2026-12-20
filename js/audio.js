// 오디오: 재생, 디코딩, 타격음
import { DEMO_SONGS, renderDemoSong } from './synth.js';

let ctx = null;
let musicGain, sfxGain;
const bufCache = new Map(); // songId -> AudioBuffer (최근 3곡)

export function getCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    musicGain = ctx.createGain();
    sfxGain = ctx.createGain();
    musicGain.connect(ctx.destination);
    sfxGain.connect(ctx.destination);
  }
  return ctx;
}

export async function resumeCtx() {
  const c = getCtx();
  if (c.state !== 'running') { try { await c.resume(); } catch (e) {} }
  return c;
}

export function setVolumes(music, sfx) {
  getCtx();
  musicGain.gain.value = music;
  sfxGain.gain.value = sfx;
}

export function outputLatency() {
  const c = getCtx();
  return (c.outputLatency || 0) + (c.baseLatency || 0);
}

export async function decodeArrayBuffer(ab) {
  const c = getCtx();
  return await new Promise((resolve, reject) => {
    const p = c.decodeAudioData(ab, resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
}

export function monoData(buffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const a = buffer.getChannelData(0), b = buffer.getChannelData(1);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) * 0.5;
  return out;
}

function remember(id, buf) {
  bufCache.delete(id);
  bufCache.set(id, buf);
  while (bufCache.size > 3) bufCache.delete(bufCache.keys().next().value);
}

export function demoBuffer(songId) {
  const def = DEMO_SONGS.find(s => s.id === songId);
  if (!def) return null;
  const r = renderDemoSong(def);
  const c = getCtx();
  const buf = c.createBuffer(1, r.data.length, r.sampleRate);
  buf.copyToChannel ? buf.copyToChannel(r.data, 0) : buf.getChannelData(0).set(r.data);
  return { buf, raw: r };
}

// 곡의 AudioBuffer 얻기 (캐시)
export async function loadSongBuffer(song) {
  if (bufCache.has(song.id)) { const b = bufCache.get(song.id); remember(song.id, b); return b; }
  let buf;
  if (song.demo) buf = demoBuffer(song.id).buf;
  else {
    const ab = await song.audio.arrayBuffer();
    buf = await decodeArrayBuffer(ab);
  }
  remember(song.id, buf);
  return buf;
}

export function cacheBuffer(id, buf) { remember(id, buf); }
export function forgetBuffer(id) { bufCache.delete(id); }

// 음악 재생기: 시간 기준은 AudioContext 시계
// 곡 소리 크기 맞추기용 배율 (크게 녹음된 곡은 줄이고 작은 곡은 조금 키움)
export function loudnessGain(buffer) {
  const ch = buffer.numberOfChannels || 1;
  const len = buffer.length;
  const step = Math.max(1, Math.floor(len / 200000));
  let sum = 0, n = 0;
  for (let c = 0; c < ch; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < len; i += step) { sum += d[i] * d[i]; n++; }
  }
  const rms = Math.sqrt(sum / Math.max(1, n));
  if (!(rms > 1e-4)) return 1;
  return Math.max(0.35, Math.min(1.6, 0.14 / rms));
}

export class Player {
  constructor(buffer, gain = 1) {
    this.buffer = buffer;
    this.gain = gain;
    this.gnode = null;
    this.src = null;
    this.rate = 1;
    this.startCtx = 0;   // songTime 0 이 되는 ctx 시각
    this.pausedAt = null;
    this.playing = false;
    // 화면 시계 보정 (ctx.currentTime 은 덩어리로 갱신되므로 performance.now 로 보간)
    this._delta = null;
  }
  // songTime 위치에서 delay 초 뒤 재생 (음수 위치면 그만큼 기다렸다 재생)
  play(fromSongTime = 0, delay = 0.05, rate = 1) {
    const c = getCtx();
    this.stop();
    this.rate = rate;
    const when = c.currentTime + delay;
    this.startCtx = when - fromSongTime / rate;
    const src = c.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = rate;
    if (!this.gnode) { this.gnode = c.createGain(); this.gnode.gain.value = this.gain; this.gnode.connect(musicGain); }
    src.connect(this.gnode);
    if (fromSongTime >= 0) src.start(when, fromSongTime);
    else src.start(when - fromSongTime / rate, 0);
    this.src = src;
    this.playing = true;
    this.pausedAt = null;
  }
  fadeOut(sec = 0.6) {
    if (!this.src || !this.gnode) { this.stop(); return; }
    const c = getCtx(), t = c.currentTime;
    try {
      this.gnode.gain.setValueAtTime(this.gnode.gain.value, t);
      this.gnode.gain.linearRampToValueAtTime(0.0001, t + sec);
    } catch (e) {}
    const src = this.src;
    setTimeout(() => { if (this.src === src) this.stop(); }, sec * 1000 + 50);
  }
  stop() {
    if (this.src) { try { this.src.stop(); } catch (e) {} try { this.src.disconnect(); } catch (e) {} }
    this.src = null;
    this.playing = false;
  }
  pause() {
    if (!this.playing) return;
    this.pausedAt = this.rawTime();
    this.stop();
  }
  resume(delay = 0.05) {
    if (this.pausedAt == null) return;
    this.play(this.pausedAt, delay, this.rate);
  }
  smoothCtxTime() {
    const c = getCtx();
    const now = performance.now() / 1000;
    const d = c.currentTime - now;
    if (this._delta == null || Math.abs(d - this._delta) > 0.04) this._delta = d;
    else this._delta += (d - this._delta) * 0.05;
    return now + this._delta;
  }
  // 오프셋 반영 전 곡 시간
  rawTime() {
    if (!this.playing) return this.pausedAt ?? 0;
    return (this.smoothCtxTime() - this.startCtx) * this.rate;
  }
  // 이벤트 시각(performance 기준 ms) → 곡 시간
  eventTime(perfMs) {
    if (!this.playing) return this.pausedAt ?? 0;
    const c = getCtx();
    const ctxAt = perfMs / 1000 + (this._delta ?? (c.currentTime - performance.now() / 1000));
    return (ctxAt - this.startCtx) * this.rate;
  }
}

// ---- 타격음 (합성) ----
let noiseBuf = null;
function noise() {
  const c = getCtx();
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate * 0.3, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

let lastHit = 0;
let hitStyle = 'basic';
export function setHitStyle(v) { hitStyle = v || 'basic'; }
// 타격음 종류: 기본 외의 소리 (탭 노트용)
function styledTap(c, t) {
  const env = (node, v, dur) => { const g = c.createGain(); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur); node.connect(g); g.connect(sfxGain); return g; };
  if (hitStyle === 'clap') {
    for (let i = 0; i < 2; i++) {
      const n = c.createBufferSource(), bp = c.createBiquadFilter();
      n.buffer = noise(); bp.type = 'bandpass'; bp.frequency.value = 1300; bp.Q.value = 0.9;
      n.connect(bp); const g = c.createGain(); const st = t + i * 0.012;
      g.gain.setValueAtTime(0.0001, t); g.gain.setValueAtTime(0.55, st); g.gain.exponentialRampToValueAtTime(0.001, st + 0.07);
      bp.connect(g); g.connect(sfxGain); n.start(t); n.stop(st + 0.08);
    }
  } else if (hitStyle === 'drum') {
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(190, t); o.frequency.exponentialRampToValueAtTime(55, t + 0.12);
    env(o, 0.8, 0.16); o.start(t); o.stop(t + 0.17);
    const n = c.createBufferSource(), hp = c.createBiquadFilter();
    n.buffer = noise(); hp.type = 'highpass'; hp.frequency.value = 2500;
    n.connect(hp); env(hp, 0.15, 0.02); n.start(t); n.stop(t + 0.03);
  } else if (hitStyle === 'bell') {
    [2093, 3136].forEach((f, i) => { const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = f; env(o, i ? 0.1 : 0.22, 0.14); o.start(t); o.stop(t + 0.15); });
  } else if (hitStyle === 'soft') {
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(700, t + 0.05);
    env(o, 0.25, 0.07); o.start(t); o.stop(t + 0.08);
  }
}

export function playHit(kind = 'tap') {
  const c = getCtx();
  const t = c.currentTime;
  if (t - lastHit < 0.012 && kind === 'tap') return;
  lastHit = t;
  if ((kind === 'tap' || kind === 'hold') && hitStyle !== 'basic') { styledTap(c, t); return; }
  if (kind === 'tap' || kind === 'hold') {
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(1400, t);
    o.frequency.exponentialRampToValueAtTime(600, t + 0.04);
    g.gain.setValueAtTime(0.35, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g); g.connect(sfxGain); o.start(t); o.stop(t + 0.07);
    const n = c.createBufferSource(), ng = c.createGain(), hp = c.createBiquadFilter();
    n.buffer = noise(); hp.type = 'highpass'; hp.frequency.value = 4000;
    ng.gain.setValueAtTime(0.25, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
    n.connect(hp); hp.connect(ng); ng.connect(sfxGain); n.start(t); n.stop(t + 0.04);
  } else if (kind === 'flick') {
    const n = c.createBufferSource(), ng = c.createGain(), bp = c.createBiquadFilter();
    n.buffer = noise(); bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(1500, t); bp.frequency.exponentialRampToValueAtTime(7000, t + 0.1);
    ng.gain.setValueAtTime(0.5, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    n.connect(bp); bp.connect(ng); ng.connect(sfxGain); n.start(t); n.stop(t + 0.13);
  } else if (kind === 'crit') {
    [1318, 1976].forEach((f, i) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.22, t + i * 0.015); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      o.connect(g); g.connect(sfxGain); o.start(t + i * 0.015); o.stop(t + 0.2);
    });
  } else if (kind === 'tick') {
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'square'; o.frequency.value = 1000;
    g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
    o.connect(g); g.connect(sfxGain); o.start(t); o.stop(t + 0.05);
  }
}

// 박자 맞추기(오프셋 측정)용 메트로놈: when(ctx 시각)에 클릭
export function scheduleClick(when, accent = false) {
  const c = getCtx();
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'square'; o.frequency.value = accent ? 1600 : 1000;
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(0.4, when + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  o.connect(g); g.connect(musicGain); o.start(when); o.stop(when + 0.06);
}

// ---- 곡 선택 미리듣기 ----
let prev = null;
export function previewPlay(buffer, start, dur = 14, gain = 1) {
  previewStop();
  const c = getCtx();
  const src = c.createBufferSource(), g = c.createGain();
  src.buffer = buffer;
  src.loop = true;
  src.loopStart = Math.max(0, start);
  src.loopEnd = Math.min(buffer.duration, start + dur);
  src.connect(g); g.connect(musicGain);
  const t = c.currentTime;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.01, 0.8 * gain), t + 0.8);
  src.start(t, Math.max(0, start));
  prev = { src, g };
}
export function previewStop() {
  if (!prev) return;
  const c = getCtx();
  const { src, g } = prev;
  prev = null;
  try {
    g.gain.cancelScheduledValues(c.currentTime);
    g.gain.setValueAtTime(g.gain.value, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.25);
    src.stop(c.currentTime + 0.3);
  } catch (e) {}
}
