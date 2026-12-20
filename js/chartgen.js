// 음악 파일에서 박자와 소리의 시작점(온셋)을 찾아 채보를 자동으로 만듭니다.
// 순수 JS라서 브라우저와 Node 양쪽에서 동작합니다.

import { mulberry32, hashString, clamp, yieldUI, DIFFS } from './util.js';

const N = 1024;       // FFT 크기
const HOP = 256;      // 프레임 간격
// 스펙트럼 플럭스는 실제 소리 시작보다 살짝 늦게 잡히므로 보정 (테스트로 맞춘 값)
const ONSET_LAG = 0.012;

// ---------- FFT ----------
function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0, x = i;
    for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

function movingAverage(arr, radius) {
  const n = arr.length, out = new Float32Array(n);
  let sum = 0, cnt = 0;
  // 누적합
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + arr[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - radius), b = Math.min(n, i + radius + 1);
    out[i] = (pre[b] - pre[a]) / (b - a);
  }
  return out;
}

function percentile(arr, p) {
  const a = Array.from(arr).sort((x, y) => x - y);
  if (!a.length) return 0;
  return a[Math.min(a.length - 1, Math.floor(p * a.length))];
}

// ---------- 분석 ----------
export async function analyzeAudio(input, sampleRate, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  // 1) 다운샘플 (약 22kHz)
  const factor = Math.max(1, Math.round(sampleRate / 22050));
  const sr = sampleRate / factor;
  const len = Math.floor(input.length / factor);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (let k = 0; k < factor; k++) s += input[i * factor + k];
    x[i] = s / factor;
  }
  const frameRate = sr / HOP;
  const frames = Math.max(1, Math.floor((len - N) / HOP) + 1);
  const fft = makeFFT(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const re = new Float64Array(N), im = new Float64Array(N);
  const half = N / 2;
  const binHz = sr / N;
  const lowEnd = Math.max(2, Math.round(200 / binHz));
  const midEnd = Math.round(2000 / binHz);
  let prevLog = new Float32Array(half);
  let curLog = new Float32Array(half);
  const fluxLow = new Float32Array(frames), fluxMid = new Float32Array(frames), fluxHigh = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const centroid = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[off + i] || 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    let fl = 0, fm = 0, fh = 0, cw = 0, cs = 0;
    for (let b = 1; b < half; b++) {
      const mag = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
      const L = Math.log(1 + 100 * mag);
      curLog[b] = L;
      const d = L - prevLog[b];
      if (d > 0) {
        if (b < lowEnd) fl += d; else if (b < midEnd) fm += d; else fh += d;
        cw += d * Math.log2(b * binHz); cs += d;
      }
    }
    fluxLow[f] = fl; fluxMid[f] = fm; fluxHigh[f] = fh;
    centroid[f] = cs > 0 ? cw / cs : 0;
    const t = prevLog; prevLog = curLog; curLog = t;
    if ((f & 511) === 0) { onProgress(0.6 * f / frames); await yieldUI(); }
  }
  fluxLow[0] = fluxMid[0] = fluxHigh[0] = 0;
  // 2) 밴드별 정규화 후 합치기
  const norm = (a) => { const p = percentile(a, 0.98) || 1; for (let i = 0; i < a.length; i++) a[i] /= p; return a; };
  norm(fluxLow); norm(fluxMid); norm(fluxHigh);
  const env = new Float32Array(frames);
  for (let i = 0; i < frames; i++) env[i] = fluxLow[i] * 1.0 + fluxMid[i] * 0.9 + fluxHigh[i] * 0.6;
  const localMean = movingAverage(env, 10);
  const det = new Float32Array(frames);
  for (let i = 0; i < frames; i++) det[i] = Math.max(0, env[i] - localMean[i]);
  onProgress(0.65); await yieldUI();

  // 3) 피크(온셋) 찾기
  const wideMean = movingAverage(env, 24);
  let mean = 0; for (const v of env) mean += v; mean /= frames;
  let sd = 0; for (const v of env) sd += (v - mean) ** 2; sd = Math.sqrt(sd / frames);
  const rmsP = percentile(rms, 0.95) || 1;
  const peaks = [];
  let lastPeak = -10;
  for (let i = 3; i < frames - 3; i++) {
    const v = env[i];
    if (v < env[i - 1] || v < env[i + 1] || v < env[i - 2] || v < env[i + 2] || v < env[i - 3] || v < env[i + 3]) continue;
    if (v < wideMean[i] + 0.3 * sd) continue;
    if (rms[i] < rmsP * 0.03) continue;
    if (i - lastPeak < 4) { // 너무 가까우면 더 센 쪽만
      const prev = peaks[peaks.length - 1];
      if (prev && v > prev.s) peaks.pop(); else continue;
    }
    const lowR = fluxLow[i] / (fluxLow[i] + fluxMid[i] + fluxHigh[i] + 1e-6);
    peaks.push({ f: i, t: i / frameRate + (N / 2) / sr - HOP / sr * 0.5 + ONSET_LAG, s: v - wideMean[i] * 0.5, low: lowR, c: centroid[i] });
    lastPeak = i;
  }
  onProgress(0.7); await yieldUI();

  // 4) 템포 추정 (자기상관 + 콤 필터)
  const minLag = Math.floor(frameRate * 60 / 210), maxLag = Math.ceil(frameRate * 60 / 55);
  const ac = new Float32Array(maxLag * 4 + 2);
  const acLen = Math.min(frames, Math.floor(frameRate * 120)); // 최대 2분 구간
  const start = Math.max(0, Math.floor((frames - acLen) / 2));
  for (let lag = 1; lag < ac.length && lag < acLen; lag++) {
    let s = 0;
    for (let i = start; i < start + acLen - lag; i++) s += det[i] * det[i + lag];
    ac[lag] = s / (acLen - lag);
  }
  const acAt = (l) => { const a = Math.floor(l), b = a + 1, fr = l - a; return (ac[a] || 0) * (1 - fr) + (ac[b] || 0) * fr; };
  let bestLag = 0, bestScore = -1;
  const scoreLag = (lag) => {
    let s = 0;
    for (let k = 1; k <= 4; k++) s += acAt(lag * k) / k;
    const bpm = 60 * frameRate / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.8) ** 2);
    return s * w;
  };
  for (let lag = minLag; lag <= maxLag; lag += 0.25) {
    const sc = scoreLag(lag);
    if (sc > bestScore) { bestScore = sc; bestLag = lag; }
  }
  // 2배/3배 관계 후보도 비교 (가중치 없는 콤 점수로)
  const rawLag = (lag) => { let s = 0; for (let k = 1; k <= 4; k++) s += acAt(lag * k); return s / 4; };
  if (opts.debug) opts.debug.tempo = [];
  for (const r of [2 / 3, 3 / 2, 1 / 2, 2, 3 / 4, 4 / 3]) {
    const lag = bestLag * r;
    const b = 60 * frameRate / lag;
    if (b < 70 || b > 210) continue;
    const raw = rawLag(lag), cur = rawLag(bestLag);
    if (opts.debug) opts.debug.tempo.push([b, raw, cur]);
    if (raw > cur * (b > 95 && b < 185 ? 1.03 : 1.1)) bestLag = lag;
  }
  let bpm = 60 * frameRate / bestLag;
  if (opts.bpmHint && opts.bpmHint > 30) bpm = opts.bpmHint;
  else {
    while (bpm < 80) bpm *= 2;
    while (bpm > 200) bpm /= 2;
  }
  onProgress(0.75); await yieldUI();

  // 5) 비트 추적 (동적 계획법)
  const period = 60 * frameRate / bpm;
  const o = new Float32Array(frames);
  let osd = 0; for (const v of det) osd += v * v; osd = Math.sqrt(osd / frames) || 1;
  for (let i = 0; i < frames; i++) o[i] = det[i] / osd;
  // 구간별 템포 (중간에 빨라지거나 느려지는 곡용)
  const localPer = new Float32Array(frames).fill(period);
  if (!opts.bpmHint) {
    const win = Math.round(8 * frameRate), hop = Math.round(2 * frameRate);
    const pts = [];
    for (let c0 = 0; c0 + win <= frames; c0 += hop) {
      let bestL = period, bestS = -1;
      for (let L = period * 0.72; L <= period * 1.4; L += 0.25) {
        let sc = 0;
        for (let k = 1; k <= 3; k++) {
          const lag = L * k, a = Math.floor(lag), fr = lag - a;
          let s1 = 0, s2 = 0;
          for (let i = c0; i < c0 + win - a - 1; i++) { s1 += det[i] * det[i + a]; s2 += det[i] * det[i + a + 1]; }
          sc += ((1 - fr) * s1 + fr * s2) / k;
        }
        sc *= Math.exp(-0.5 * (Math.log(L / period) / 0.25) ** 2); // 전체 템포에서 너무 먼 값은 덜 믿기
        if (sc > bestS) { bestS = sc; bestL = L; }
      }
      pts.push({ f: c0 + win / 2, L: bestL });
      if ((pts.length & 7) === 0) await yieldUI();
    }
    // 3개씩 중앙값으로 다듬기
    const sm = pts.map((p, i) => {
      const a = [pts[i - 1]?.L ?? p.L, p.L, pts[i + 1]?.L ?? p.L].sort((x, y) => x - y);
      return { f: p.f, L: a[1] };
    });
    const varies = sm.some(p => Math.abs(p.L / period - 1) > 0.06);
    if (varies && sm.length > 1) {
      let j = 0;
      for (let i = 0; i < frames; i++) {
        while (j + 1 < sm.length && sm[j + 1].f <= i) j++;
        if (i <= sm[0].f) localPer[i] = sm[0].L;
        else if (j + 1 >= sm.length) localPer[i] = sm[sm.length - 1].L;
        else { const t = (i - sm[j].f) / (sm[j + 1].f - sm[j].f); localPer[i] = sm[j].L * (1 - t) + sm[j + 1].L * t; }
      }
    }
  }
  const C = new Float32Array(frames), back = new Int32Array(frames).fill(-1);
  const tight = 100;
  let maxPer = period; for (let i = 0; i < frames; i += 50) maxPer = Math.max(maxPer, localPer[i]);
  const lo = Math.max(1, Math.round(period * 0.72 / 2)), hi = Math.round(maxPer * 2);
  for (let i = 0; i < frames; i++) {
    let best = -1e9, bi = -1;
    const P = localPer[i];
    for (let d = lo; d <= hi && i - d >= 0; d++) {
      const v = C[i - d] - tight * Math.log(d / P) ** 2;
      if (v > best) { best = v; bi = i - d; }
    }
    C[i] = o[i] + (bi >= 0 && best > 0 ? best : 0);
    back[i] = bi >= 0 && best > 0 ? bi : -1;
    if ((i & 4095) === 0) await yieldUI();
  }
  let endF = frames - 1, endBest = -1e9;
  for (let i = Math.max(0, frames - Math.round(period * 2)); i < frames; i++) if (C[i] > endBest) { endBest = C[i]; endF = i; }
  const beatFrames = [];
  for (let i = endF; i >= 0; i = back[i]) beatFrames.push(i);
  beatFrames.reverse();
  const tOff = (N / 2) / sr - HOP / sr * 0.5 + ONSET_LAG;
  const frameToTime = (f) => f / frameRate + tOff;
  let beats = beatFrames.map(frameToTime);
  onProgress(0.8); await yieldUI();

  // 6) 템포가 일정하면 직선으로 맞춰서 깔끔한 격자로 만들기
  let steady = false;
  if (beats.length > 8) {
    const n = beats.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += i; sy += beats[i]; sxx += i * i; sxy += i * beats[i]; }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    const icpt = (sy - slope * sx) / n;
    // 로버스트하게: 오차 큰 비트 빼고 한 번 더
    let resid = beats.map((b, i) => Math.abs(b - (icpt + slope * i)));
    const medRes = percentile(resid, 0.5);
    if (medRes < 0.02) {
      // 피크 위치로 위상 미세 조정
      const per = slope;
      let bestPh = 0, bestSum = -1;
      for (let ph = -0.04; ph <= 0.04; ph += 0.002) {
        let s = 0;
        for (let i = 0; i < n; i++) {
          const f = Math.round((icpt + ph + per * i - tOff) * frameRate);
          if (f >= 0 && f < frames) s += o[f];
        }
        if (s > bestSum) { bestSum = s; bestPh = ph; }
      }
      steady = true;
      bpm = 60 / per;
      beats = beats.map((_, i) => icpt + bestPh + per * i);
    }
  }
  if (!steady && beats.length > 6) {
    // 템포가 바뀌는 곡: 앞뒤 2박씩 직선으로 맞춰 흔들림 줄이기
    const sm = beats.map((b, i) => {
      const a = Math.max(0, i - 2), z = Math.min(beats.length - 1, i + 2);
      let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
      for (let k = a; k <= z; k++) { sx += k; sy += beats[k]; sxx += k * k; sxy += k * beats[k]; n++; }
      const sl = (n * sxy - sx * sy) / (n * sxx - sx * sx), ic = (sy - sl * sx) / n;
      return ic + sl * i;
    });
    beats = sm;
    const ds = []; for (let i = 1; i < beats.length; i++) ds.push(beats[i] - beats[i - 1]);
    bpm = 60 / percentile(ds, 0.5);
  }
  // 곡 전체를 덮도록 앞뒤로 비트 연장
  const duration = input.length / sampleRate;
  if (beats.length < 2) {
    const p = 60 / bpm;
    beats = [];
    for (let t = 0; t < duration; t += p) beats.push(t);
  }
  {
    const p0 = beats[1] - beats[0];
    while (beats[0] - p0 > -0.001) beats.unshift(beats[0] - p0);
    const p1 = beats[beats.length - 1] - beats[beats.length - 2];
    while (beats[beats.length - 1] + p1 < duration) beats.push(beats[beats.length - 1] + p1);
  }
  // 박자표: 4비트 중 어느 박이 1박(다운비트)인지
  let downPhase = 0, dpBest = -1;
  for (let ph = 0; ph < 4; ph++) {
    let s = 0;
    for (let i = ph; i < beats.length; i += 4) {
      const f = Math.round((beats[i] - tOff) * frameRate);
      if (f >= 0 && f < frames) s += fluxLow[f] * 1.5 + env[f];
    }
    if (s > dpBest) { dpBest = s; downPhase = ph; }
  }
  onProgress(0.85); await yieldUI();
  const rmsNorm = new Float32Array(frames);
  for (let i = 0; i < frames; i++) rmsNorm[i] = rms[i] / rmsP;
  return {
    bpm: Math.round(bpm * 100) / 100, steady, beats, downPhase, duration, frameRate,
    timeOffset: tOff,
    peaks, rms: rmsNorm, env,
  };
}

// ---------- 난이도별 설정 ----------
const CFG = {
  easy:   { wide: 0.6, jackRun: 0, slide: 0,    slideMax: 0, flickDir: 0,   sub: 1, nps: 1.3, minGap: 0.40, chord: 0.0,  holdBeats: 2,   overlapHold: 0,    flick: 0.03, crit: 0.03, fillBeats: 4, jack: 0.6, maxLocal: 3,  range: [5, 9] },
  normal: { wide: 0.65, jackRun: 0.08, slide: 0.25, slideMax: 1, flickDir: 0,   sub: 2, nps: 2.3, minGap: 0.24, chord: 0.03, holdBeats: 2,   overlapHold: 0,    flick: 0.06, crit: 0.03, fillBeats: 2, jack: 0.32, maxLocal: 5,  range: [10, 16] },
  hard:   { wide: 0.65, jackRun: 0.18,  slide: 0.4,  slideMax: 2, flickDir: 0,   sub: 2, nps: 3.5, minGap: 0.16, chord: 0.08, holdBeats: 1.5, overlapHold: 0.03, flick: 0.08, crit: 0.035, fillBeats: 2, jack: 0.22, maxLocal: 7,  range: [16, 23] },
  expert: { wide: 0.74, jackRun: 0.25, slide: 0.5,  slideMax: 3, flickDir: 0,   sub: 4, nps: 5.1, minGap: 0.105, chord: 0.12, holdBeats: 1, overlapHold: 0.05, flick: 0.1,  crit: 0.04, fillBeats: 1, jack: 0.16, maxLocal: 10, range: [22, 30] },
  master: { wide: 0.76, jackRun: 0.3, slide: 0.55, slideMax: 4, flickDir: 0,   sub: 4, nps: 6.9, minGap: 0.075, chord: 0.17, holdBeats: 1, overlapHold: 0.06, flick: 0.12, crit: 0.045, fillBeats: 1, jack: 0.12, maxLocal: 13, range: [26, 36] },
};

// 박마다 셋잇단(스윙) 느낌인지 알아보기: 1/3, 2/3 자리 소리가 1/4, 3/4 자리보다 확실히 세면 셋잇단
export function tripletBeats(an) {
  const { beats, peaks } = an;
  const n = Math.max(0, beats.length - 1);
  const raw = new Array(n).fill(false);
  let pi = 0;
  const sorted = peaks.slice().sort((a, b) => a.t - b.t);
  for (let i = 0; i < n; i++) {
    const a = beats[i], b = beats[i + 1], L = b - a;
    while (pi < sorted.length && sorted[pi].t < a - L * 0.1) pi++;
    let s16 = 0, s3 = 0, s0 = 0;
    for (let j = pi; j < sorted.length && sorted[j].t < b - L * 0.1; j++) {
      const ph = (sorted[j].t - a) / L, v = sorted[j].s;
      const d16 = Math.min(Math.abs(ph - 0.25), Math.abs(ph - 0.5), Math.abs(ph - 0.75));
      const d3 = Math.min(Math.abs(ph - 1 / 3), Math.abs(ph - 2 / 3));
      if (Math.abs(ph) < 0.06) s0 = Math.max(s0, v);
      if (d3 < 0.045 && d3 < d16) s3 += v;
      else if (d16 < 0.045 && d16 < d3) s16 += v; // 1/4, 1/2, 3/4 자리
    }
    raw[i] = s3 > 0.05 && s3 > s16 * 1.4 && s3 > s0 * 0.2;
    if (an._tripDebug) an._tripDebug.push([s0, s3, s16]);
  }
  // 앞뒤 2박까지 보고 다수결 (한두 박 실수 무시)
  const out = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let c = 0, m = 0;
    for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < n) { m++; if (raw[k]) c++; }
    out[i] = c * 2 > m;
  }
  return out;
}

function buildGrid(an) {
  // 16분음표 격자 (셋잇단 박은 1/3, 2/3 자리)
  const g = [];
  const { beats, downPhase } = an;
  const trip = tripletBeats(an);
  for (let i = 0; i < beats.length - 1; i++) {
    const a = beats[i], b = beats[i + 1];
    const down = ((i - downPhase) % 4 + 4) % 4 === 0;
    if (trip[i]) {
      g.push({ t: a, k: 0, beat: i, down, s: 0, low: 0.5, c: 0, peak: false });
      g.push({ t: a + (b - a) / 3, k: 1, beat: i, down: false, s: 0, low: 0.5, c: 0, peak: false, tri: true });
      g.push({ t: a + (b - a) * 2 / 3, k: 2, beat: i, down: false, s: 0, low: 0.5, c: 0, peak: false, tri: true });
      continue;
    }
    for (let k = 0; k < 4; k++) {
      g.push({ t: a + (b - a) * k / 4, k, beat: i, down: k === 0 && down, s: 0, low: 0.5, c: 0, peak: false });
    }
  }
  const last = beats.length - 1;
  g.push({ t: beats[last], k: 0, beat: last, down: ((last - downPhase) % 4 + 4) % 4 === 0, s: 0, low: 0.5, c: 0, peak: false });
  return g;
}

function nearestIdx(grid, t) {
  let lo = 0, hi = grid.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (grid[m].t < t) lo = m; else hi = m; }
  return Math.abs(grid[lo].t - t) <= Math.abs(grid[hi].t - t) ? lo : hi;
}

function rmsAt(an, t) {
  const f = Math.round((t - an.timeOffset) * an.frameRate);
  return an.rms[Math.max(0, Math.min(an.rms.length - 1, f))] || 0;
}
function rmsMean(an, t0, t1) {
  let f0 = Math.max(0, Math.round((t0 - an.timeOffset) * an.frameRate));
  let f1 = Math.min(an.rms.length - 1, Math.round((t1 - an.timeOffset) * an.frameRate));
  if (f1 < f0) return 0;
  let s = 0; for (let f = f0; f <= f1; f++) s += an.rms[f];
  return s / (f1 - f0 + 1);
}

export function generateChart(an, diffKey, seedStr = 'song') {
  const cfg = CFG[diffKey];
  const rng = mulberry32(hashString(seedStr + ':' + diffKey));
  const grid = buildGrid(an);
  const beatLen = 60 / an.bpm;
  // 피크를 격자에 붙이기
  for (const p of an.peaks) {
    const i = nearestIdx(grid, p.t);
    const g = grid[i];
    const tol = Math.min(0.07, beatLen / 4 * 0.45);
    if (Math.abs(g.t - p.t) > tol) continue;
    if (p.s > g.s) { g.s = p.s; g.low = p.low; g.c = p.c; g.peak = true; }
  }
  const step = 4 / cfg.sub;
  // 연주할 구간(소리가 있는 구간)
  let firstT = Infinity, lastT = -Infinity;
  for (const p of an.peaks) { if (p.t < firstT) firstT = p.t; if (p.t > lastT) lastT = p.t; }
  if (!isFinite(firstT)) { firstT = 0; lastT = an.duration; }
  firstT = Math.max(firstT, 0.8); // 시작 직후 너무 빨리 나오지 않게
  lastT = Math.min(lastT, an.duration - 0.3);
  const activeDur = Math.max(5, lastT - firstT);
  const posBonus = (g) => g.down ? 1.35 : g.k === 0 ? 1.2 : g.k === 2 ? 1.0 : 0.85;
  const cands = [];
  grid.forEach((g, idx) => {
    if (g.k % step !== 0) return;
    if (g.t < firstT - 0.02 || g.t > lastT + 0.02) return;
    const energy = rmsAt(an, g.t + 0.03);
    let s = g.peak ? g.s : 0;
    if (!g.peak && g.k === 0 && energy > 0.25) s = 0.12 * energy; // 박 위치는 약하게라도 후보
    if (s <= 0) return;
    cands.push({ idx, t: g.t, score: s * posBonus(g) * (0.92 + 0.16 * rng()), g });
  });
  // 많은 순서대로 고르기 (최소 간격 지키면서)
  const minGap = cfg.minGap;
  const target = Math.round(cfg.nps * activeDur);
  const sorted = cands.slice().sort((a, b) => b.score - a.score);
  const taken = []; // 시간순 배열
  const insertPos = (t) => { let lo = 0, hi = taken.length; while (lo < hi) { const m = (lo + hi) >> 1; if (taken[m].t < t) lo = m + 1; else hi = m; } return lo; };
  const canPlace = (t, gap) => {
    const p = insertPos(t);
    if (p > 0 && t - taken[p - 1].t < gap - 1e-6) return false;
    if (p < taken.length && taken[p].t - t < gap - 1e-6) return false;
    return true;
  };
  for (const c of sorted) {
    if (taken.length >= target) break;
    if (canPlace(c.t, minGap)) taken.splice(insertPos(c.t), 0, c);
  }
  // 긴 공백 채우기
  const maxGap = cfg.fillBeats * beatLen * 1.01;
  for (let pass = 0; pass < 3; pass++) {
    let added = false;
    for (let i = -1; i < taken.length; i++) {
      const a = i >= 0 ? taken[i].t : firstT - minGap;
      const b = i + 1 < taken.length ? taken[i + 1].t : lastT + minGap;
      if (b - a <= maxGap) continue;
      let best = null;
      for (const c of cands) {
        if (c.t <= a + minGap || c.t >= b - minGap) continue;
        if (rmsAt(an, c.t + 0.03) < 0.15) continue;
        if (!best || c.score > best.score) best = c;
      }
      if (best && canPlace(best.t, minGap)) { taken.splice(insertPos(best.t), 0, best); added = true; i++; }
    }
    if (!added) break;
  }
  // 1초 창 밀도 제한
  for (let i = 0; i < taken.length; i++) {
    let j = i;
    while (j < taken.length && taken[j].t - taken[i].t < 1.0) j++;
    if (j - i > cfg.maxLocal) {
      let wi = i;
      for (let k = i; k < j; k++) if (taken[k].score < taken[wi].score) wi = k;
      taken.splice(wi, 1); i = Math.max(-1, i - 2);
    }
  }
  // 점수 순위(강세)
  const scores = taken.map(c => c.score).sort((a, b) => b - a);
  const thr = (frac) => frac <= 0 ? Infinity : scores[Math.min(scores.length - 1, Math.floor(frac * scores.length))] ?? Infinity;
  const chordThr = thr(cfg.chord), critThr = thr(cfg.crit);
  // 노트 속성 정하기
  const notes = [];
  let holdUntil = -1, holdLane = -1;
  const snapT = (t) => grid[nearestIdx(grid, t)].t;
  for (let i = 0; i < taken.length; i++) {
    const c = taken[i];
    const next = taken[i + 1];
    const gap = next ? next.t - c.t : 99;
    const n = { t: c.t, lane: 0, type: 'tap', _c: c };
    const sustained = rmsMean(an, c.t + 0.08, c.t + Math.min(gap, 4 * beatLen) * 0.7) > 0.55 * Math.max(0.05, rmsAt(an, c.t + 0.05));
    const inHold = c.t < holdUntil + 1e-6;
    if (!inHold && gap >= cfg.holdBeats * beatLen * 0.99 && rng() < (sustained ? 0.7 : 0.25)) {
      let end = snapT(next ? next.t - Math.max(beatLen * 0.5, minGap * 1.5) : c.t + 2 * beatLen);
      if (end - c.t >= beatLen * 0.74) { n.type = 'hold'; n.end = end; }
    } else if (!inHold && cfg.overlapHold > 0 && c.g.k === 0 && gap < beatLen && rng() < cfg.overlapHold && sustained) {
      const end = snapT(c.t + 2 * beatLen);
      // 이 롱노트 사이에 있던 노트들은 나중에 빠져요 (롱노트 중에는 다른 노트 없음)
      if (end < lastT) { n.type = 'hold'; n.end = end; n.overlap = true; }
    }
    if (n.type === 'tap') {
      const phraseEnd = gap >= beatLen * 0.98;
      if ((phraseEnd && rng() < cfg.flick * 2.2) || rng() < cfg.flick * 0.4) n.type = 'flick';
    }
    if (c.score >= critThr && c.g.k === 0) n.crit = true;
    n.chord = !inHold && c.score >= chordThr && c.g.k % 2 === 0 && n.type !== 'hold' && (diffKey !== 'normal' || c.g.down);
    if (n.type === 'hold') { holdUntil = n.end; }
    notes.push(n);
  }
  // 레인 배치 (소리 높낮이 흐름을 따라 움직이기)
  const out = [];
  let prevLane = rng() < 0.5 ? 2 : 3, prevT = -10, prevC = 0, dir = rng() < 0.5 ? -1 : 1;
  let jackLeft = 0, prevW = 1, prevGap = 0; // 연타: 같은 자리를 몇 번 더 칠지 (일정한 빠르기로 이어지는 구간에서 더 잘 나와요)
  const holds = []; // {lane, end}
  const usage = [0, 0, 0, 0, 0, 0];
  const busy = (lane, t) => holds.some(h => h.lane === lane && t < h.end + 0.06 && t > h.start - 0.01);
  for (const n of notes) {
    const gap = n.t - prevT;
    const cc = n._c.g.c || prevC;
    const delta = cc - prevC;
    if (Math.abs(delta) > 0.08) dir = delta > 0 ? 1 : -1;
    else if (gap > beatLen * 0.9 && rng() < 0.4) dir = -dir;
    else if (gap < 0.14 && rng() < 0.35) dir = -dir; // 빠른 구간은 계단/트릴 섞기
    let stepSize = 1 + (rng() < 0.35 ? 1 : 0) + (Math.abs(delta) > 0.5 ? 1 : 0);
    if (gap < 0.14) stepSize = 1;
    // 같은 방향 후보 중에서 덜 쓴 레인을 고르기 (가운데로 몰리지 않게)
    if ((dir > 0 && prevLane >= 5) || (dir < 0 && prevLane <= 0)) dir = -dir;
    const meanUse = usage.reduce((x, y) => x + y, 0) / 6 + 0.5;
    let lane = prevLane + dir, best = Infinity;
    for (let l = 0; l < 6; l++) {
      const d = (l - prevLane) * dir;
      if (d < 1 || d > stepSize + 1) continue;
      const cost = Math.abs(d - stepSize) * 0.9 + (usage[l] / meanUse) * 1.5 + rng() * 0.25;
      if (cost < best) { best = cost; lane = l; }
    }
    lane = clamp(lane, 0, 5);
    // 연타: 빠른 구간에서 같은 자리를 연달아 치기 (같은 음이 반복될수록 잘 나와요)
    let inJack = false;
    const fast = gap >= 0.095 && gap <= beatLen * 0.55 && prevT > 0;
    if (cfg.jackRun > 0 && fast && !n.chord && n.type !== 'hold') {
      if (jackLeft > 0) inJack = true;
      else if (rng() < Math.min(0.85, (Math.abs(delta) < 0.03 ? cfg.jackRun * 3 : Math.abs(delta) < 0.06 ? cfg.jackRun : cfg.jackRun * 0.35) * (Math.abs(gap - prevGap) < gap * 0.12 ? 2 : 1))) { jackLeft = 2 + Math.floor(rng() * (diffKey === 'hard' ? 2 : 4)); inJack = true; }
    }
    if (inJack) { lane = prevLane; jackLeft--; if (n.type === 'flick' && jackLeft > 0) n.type = 'tap'; }
    else { jackLeft = 0; if (lane === prevLane && gap < cfg.jack) lane = clamp(lane + (lane >= 3 ? -1 : 1), 0, 5); }
    // 홀드 중인 레인 피하기
    let tries = 0;
    while (busy(lane, n.t) && tries < 6) { lane = (lane + (dir > 0 ? 1 : 5)) % 6; tries++; }
    if (busy(lane, n.t)) continue;
    // 홀드 꼬리 끝과 같은 레인에 바로 붙지 않게
    const note = { t: Math.round(n.t * 1000) / 1000, lane, type: n.type };
    if (n.crit) note.crit = true;
    // 넓은 노트: 센 소리일수록 잘 나와요 (2칸, 가끔 3칸)
    let w = 1;
    if (inJack) w = prevW; // 연타는 같은 넓이로 이어서
    else if (!n.chord && rng() < Math.min(0.9, cfg.wide * (n.crit ? 1.3 : 1))) w = rng() < 0.1 && diffKey !== 'easy' ? 3 : 2;
    if (w > 1) { note.w = w; if (note.lane > 6 - w) note.lane = 6 - w; }
    if (n.type === 'hold') {
      note.end = Math.round(n.end * 1000) / 1000;
      // 슬라이드: 누른 채로 옆으로 미끄러지는 롱노트
      if (cfg.slide > 0 && n.end - n.t >= beatLen * 0.9 && rng() < cfg.slide) {
        // 슬라이드는 길게: 2~3박 동안 천천히 옆으로 (그 사이 노트는 나중에 빠져요)
        const want = n.t + beatLen * (2 + Math.floor(rng() * 2));
        if (want < lastT - beatLen) { note.end = Math.round(Math.max(n.end, want) * 1000) / 1000; n.end = note.end; }
        const room = 6 - w;
        let shift = 1 + Math.floor(rng() * cfg.slideMax);
        let d = rng() < 0.5 ? -1 : 1;
        if (note.lane + d * shift < 0 || note.lane + d * shift > room) d = -d;
        const to = clamp(note.lane + d * shift, 0, room);
        if (to !== note.lane && note.end - note.t >= Math.max(beatLen * 1.9, 0.8)) note.to = to;
      }
      holds.push({ lane: note.lane, start: n.t, end: n.end });
    }
    if (n.type === 'flick' && cfg.flickDir > 0 && rng() < cfg.flickDir) note.dir = note.lane < 2 ? 1 : note.lane > 3 - (w - 1) ? -1 : (rng() < 0.5 ? -1 : 1);
    out.push(note);
    if (note.to != null) lane = note.to; // 다음 노트는 슬라이드 끝 근처에서 이어져요
    else lane = note.lane;
    prevW = note.w || 1;
    // 동시치기
    if (n.chord) {
      let l2 = 5 - lane;
      if (Math.abs(l2 - lane) < 2) l2 = lane < 3 ? lane + 3 : lane - 3;
      const nwid = note.w || 1;
      const overlapWide = l2 >= note.lane && l2 < note.lane + nwid;
      if (!overlapWide && !busy(l2, n.t) && !holds.some(h => n.t > h.start - 0.01 && n.t < h.end + 0.06)) {
        const n2 = { t: note.t, lane: l2, type: n.type === 'flick' ? 'flick' : 'tap' };
        if (n.crit) n2.crit = true;
        out.push(n2);
      }
    }
    for (let l = 0; l < 6; l++) usage[l] *= 0.96;
    usage[lane] += 1;
    prevLane = lane; prevGap = gap; prevT = n.t; prevC = cc;
  }
  out.sort((a, b) => a.t - b.t || a.lane - b.lane);
  const solo = soloHolds(out);
  return { notes: solo, level: computeLevel(solo, diffKey), auto: true };
}

// 롱노트를 누르고 있는 동안(시작부터 끝까지)은 다른 레인에 노트가 나오지 않게 해요.
// 롱노트와 같은 때나 그 사이에 있는 다른 노트는 빼고, 끝난 뒤 아주 짧은 틈 안의 노트도 빼요.
export const HOLD_GAP = 0.1;
export function holdBlocks(notes, t, except) {
  for (const h of notes) {
    if (h === except || h.type !== 'hold') continue;
    if (t >= h.t - 0.001 && t <= h.end + HOLD_GAP) return h;
  }
  return null;
}
export function soloHolds(notes) {
  const sorted = notes.slice().sort((a, b) => a.t - b.t || a.lane - b.lane);
  const out = [];
  let busyUntil = -Infinity, busyStart = -Infinity;
  for (const n of sorted) {
    // 앞 롱노트가 아직 진행 중이면 이 노트는 빼요 (롱노트든 아니든)
    if (n.t <= busyUntil + HOLD_GAP && n.t >= busyStart - 0.001) continue;
    // 롱노트가 이미 나온 다른 노트와 같은 때 시작하면, 같은 때 노트를 빼고 롱노트만 남겨요
    if (n.type === 'hold') {
      while (out.length && out[out.length - 1].t >= n.t - 0.001) out.pop();
      busyStart = n.t; busyUntil = n.end;
    }
    out.push(n);
  }
  return out;
}

// 채보 만드는 방식이 바뀌면 숫자를 올려요 (예전 자동 채보 알아보기용)
export const CHART_GEN = 7; // 5: 넓은 노트, 슬라이드 / 6: 넓은 노트 더 많이, 연타, 긴 슬라이드만 / 7: 2칸 노트가 1칸보다 많게

export function computeLevel(notes, diffKey) {
  const cfg = CFG[diffKey] || CFG.normal;
  if (!notes.length) return cfg.range[0];
  const t0 = notes[0].t, t1 = notes[notes.length - 1].end || notes[notes.length - 1].t;
  const dur = Math.max(10, t1 - t0);
  const count = notes.length + notes.filter(n => n.type === 'hold').length * 0.5;
  const avg = count / dur;
  // 4초 창 최대 밀도
  let peak = 0;
  for (let i = 0, j = 0; i < notes.length; i++) {
    while (j < notes.length && notes[j].t - notes[i].t < 4) j++;
    peak = Math.max(peak, (j - i) / 4);
  }
  let lv = 3 + 3.6 * avg + Math.max(0, peak - avg * 1.4) * 1.2;
  return Math.round(clamp(lv, cfg.range[0], cfg.range[1]));
}

export async function generateAllCharts(data, sampleRate, seedStr, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const an = await analyzeAudio(data, sampleRate, { onProgress: p => onProgress(p * 0.9), bpmHint: opts.bpmHint });
  const charts = {};
  let i = 0;
  for (const d of DIFFS) {
    charts[d.key] = generateChart(an, d.key, seedStr);
    i++; onProgress(0.9 + 0.1 * i / DIFFS.length);
    await yieldUI();
  }
  return { bpm: an.bpm, beats: an.beats, downPhase: an.downPhase, duration: an.duration, charts, firstBeat: an.beats[an.downPhase] ?? 0 };
}
