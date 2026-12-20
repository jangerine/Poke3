// 직접 만든 데모 곡(8비트 스타일)을 코드로 합성합니다.
// 외부 음원 없이 Float32Array(모노)로 소리를 만들어서 브라우저와 Node 양쪽에서 동작합니다.

import { mulberry32 } from './util.js';

const SR = 44100;

function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }

// 곡 설계도: 코드 진행, 구간, 템포
export const DEMO_SONGS = [
  {
    id: 'demo-first-steps',
    title: '첫 걸음 (데모)',
    artist: '자작 8비트',
    bpm: 128,
    key: 60, // C
    scale: [0, 2, 4, 5, 7, 9, 11],
    // I - V - vi - IV, 마디당 코드 하나 (근음의 반음 오프셋, 장/단)
    progression: [[0, 'M'], [7, 'M'], [9, 'm'], [5, 'M']],
    sections: [
      ['intro', 4], ['verse', 8], ['pre', 4], ['chorus', 8], ['verse', 4], ['chorus', 8], ['outro', 2],
    ],
    seed: 11,
    hue: 200,
  },
  {
    id: 'demo-thunder-run',
    title: '번개 질주 (데모)',
    artist: '자작 8비트',
    bpm: 168,
    key: 57, // A
    scale: [0, 2, 3, 5, 7, 8, 10],
    progression: [[0, 'm'], [8, 'M'], [3, 'M'], [10, 'M']],
    sections: [
      ['intro', 4], ['verse', 8], ['pre', 4], ['chorus', 8], ['break', 4], ['chorus', 8], ['outro', 2],
    ],
    seed: 77,
    hue: 330,
  },
  {
    // 빠른 구간(rush)에서 같은 음을 16분으로 연달아 쳐요: 연타 연습용
    id: 'demo-rapid-wave',
    title: '연타 파도 (데모)',
    artist: '자작 8비트',
    bpm: 150,
    key: 62, // D
    scale: [0, 2, 4, 5, 7, 9, 11],
    progression: [[9, 'm'], [5, 'M'], [0, 'M'], [7, 'M']],
    sections: [
      ['intro', 4], ['verse', 8], ['rush', 4], ['chorus', 8], ['break', 2], ['rush', 4], ['chorus', 8], ['outro', 2],
    ],
    seed: 2024,
    hue: 140,
  },
];

function chordTones(root, quality) {
  return quality === 'm' ? [root, root + 3, root + 7] : [root, root + 4, root + 7];
}

// 한 마디 리듬 패턴(16분음표 16칸, 1 = 음 시작)
const RHYTHMS = [
  [1,0,0,0, 1,0,1,0, 1,0,0,0, 1,0,0,0],
  [1,0,1,0, 1,0,0,0, 1,0,1,0, 1,0,0,0],
  [1,0,0,1, 0,0,1,0, 1,0,0,0, 1,0,1,0],
  [1,0,0,0, 0,0,1,0, 1,0,1,0, 1,0,0,0],
  [1,0,1,0, 1,0,1,0, 1,0,0,0, 0,0,0,0],
  [1,0,0,0, 1,0,0,0, 1,0,0,0, 0,0,0,0],
  [1,0,1,1, 1,0,1,0, 1,0,1,1, 1,0,0,0],
];

// 결정론적 멜로디 만들기: 2마디 모티프를 반복/변형
function buildMelody(song, rng) {
  const notes = []; // {start(16분 칸), len, midi}
  const totalBars = song.sections.reduce((a, s) => a + s[1], 0);
  const scaleNotes = [];
  for (let o = -1; o <= 2; o++) for (const d of song.scale) scaleNotes.push(song.key + 12 * o + d);
  const nearestScaleIndex = (m) => {
    let bi = 0, bd = 1e9;
    scaleNotes.forEach((n, i) => { const d = Math.abs(n - m); if (d < bd) { bd = d; bi = i; } });
    return bi;
  };
  const motifs = {};
  const makeMotif = (sectionName, density) => {
    const bars = [];
    for (let b = 0; b < 2; b++) {
      const pool = density === 'high' ? [1, 2, 6, 3] : density === 'low' ? [5, 0, 3] : [0, 1, 2, 3, 4];
      bars.push(RHYTHMS[pool[Math.floor(rng() * pool.length)]]);
    }
    const steps = [];
    for (let i = 0; i < 32; i++) steps.push(Math.floor(rng() * 5) - 2);
    return { bars, steps };
  };
  let bar = 0;
  let cur = nearestScaleIndex(song.key + 12);
  for (const [name, len] of song.sections) {
    const density = name === 'chorus' ? 'high' : (name === 'intro' || name === 'outro' || name === 'break') ? 'low' : 'mid';
    if (!motifs[name]) motifs[name] = makeMotif(name, density);
    const motif = motifs[name];
    if (name === 'rush') {
      // 같은 음 16분 연타 4번 + 쉼 → 다음 화음 음으로
      const RUSH = [[1,1,1,1, 0,0,1,0, 1,1,1,1, 0,0,1,0], [1,1,1,1, 1,1,1,1, 0,0,1,0, 1,0,1,0]];
      for (let b = 0; b < len; b++, bar++) {
        const [root, q] = song.progression[bar % song.progression.length];
        const chord = chordTones(song.key + root, q);
        const rhythm = RUSH[b % 2];
        for (let st = 0; st < 16; st++) {
          if (!rhythm[st]) continue;
          let m = chord[(Math.floor(st / 4) + b) % 3] + 12;
          while (m < song.key + 2) m += 12;
          while (m > song.key + 26) m -= 12;
          notes.push({ start: bar * 16 + st, len: 1, midi: m });
        }
      }
      continue;
    }
    for (let b = 0; b < len; b++, bar++) {
      if (name === 'intro' && b < len - 1) continue; // 인트로는 마지막 마디만 멜로디
      if (name === 'break' && b % 2 === 1) continue;
      const [root, q] = song.progression[bar % song.progression.length];
      const chord = chordTones(song.key + root, q);
      const rhythm = motif.bars[b % 2];
      const variation = (b >= 4 && b % 4 >= 2) ? 1 : 0;
      const starts = [];
      rhythm.forEach((on, i) => { if (on) starts.push(i); });
      starts.forEach((s, k) => {
        const next = k + 1 < starts.length ? starts[k + 1] : 16;
        const strong = s % 4 === 0;
        let idx = cur + motif.steps[(b % 2) * 16 + s] + variation * (k % 2 ? 1 : -1);
        idx = Math.max(7, Math.min(scaleNotes.length - 6, idx));
        let m = scaleNotes[idx];
        if (strong) {
          // 강박은 코드 구성음으로 맞춤
          let best = m, bd = 99;
          for (const c of chord) for (let o = -24; o <= 24; o += 12) {
            const d = Math.abs(c + o - m);
            if (d < bd) { bd = d; best = c + o; }
          }
          m = best;
          idx = nearestScaleIndex(m);
        }
        // 음역 제한
        while (m < song.key + 2) m += 12;
        while (m > song.key + 26) m -= 12;
        cur = nearestScaleIndex(m);
        notes.push({ start: bar * 16 + s, len: Math.max(1, next - s - (next - s > 2 ? 1 : 0)), midi: m });
      });
    }
  }
  return { notes, totalBars };
}

function buildArrangement(song) {
  const rng = mulberry32(song.seed);
  const { notes: melody, totalBars } = buildMelody(song, rng);
  const drums = []; // {step, type}
  const bass = [];
  const arp = [];
  let bar = 0;
  for (const [name, len] of song.sections) {
    for (let b = 0; b < len; b++, bar++) {
      const [root, q] = song.progression[bar % song.progression.length];
      const base = bar * 16;
      const last = b === len - 1;
      const chord = chordTones(song.key + root, q);
      if (name === 'outro') {
        if (b === len - 1) { drums.push({ step: base, type: 'kick' }, { step: base, type: 'crash' }); bass.push({ start: base, len: 12, midi: song.key - 24 }); }
        else { [0, 4, 8, 12].forEach(s => drums.push({ step: base + s, type: s % 8 ? 'snare' : 'kick' })); bass.push({ start: base, len: 14, midi: chord[0] - 24 }); }
        continue;
      }
      // 드럼
      if (name === 'intro') {
        [0, 8].forEach(s => drums.push({ step: base + s, type: 'kick' }));
        if (b >= 2) [4, 12].forEach(s => drums.push({ step: base + s, type: 'snare' }));
        for (let s = 0; s < 16; s += 4) drums.push({ step: base + s + 2, type: 'hat' });
      } else if (name === 'rush') {
        [0, 4, 8, 12].forEach(s => drums.push({ step: base + s, type: 'kick' }));
        [4, 12].forEach(s => drums.push({ step: base + s, type: 'snare' }));
        for (let s = 0; s < 16; s++) drums.push({ step: base + s, type: 'hat', soft: s % 4 !== 0 });
        if (b === 0) drums.push({ step: base, type: 'crash' });
        if (last) for (let s = 8; s < 16; s++) drums.push({ step: base + s, type: 'snare' });
      } else if (name === 'break') {
        drums.push({ step: base, type: 'kick' });
        if (b % 2 === 1) [8, 10, 12, 13, 14, 15].forEach(s => drums.push({ step: base + s, type: 'snare' }));
      } else {
        const chorus = name === 'chorus';
        const kicks = chorus ? [0, 3, 6, 8, 11, 14] : [0, 6, 8];
        kicks.forEach(s => drums.push({ step: base + s, type: 'kick' }));
        [4, 12].forEach(s => drums.push({ step: base + s, type: 'snare' }));
        for (let s = 0; s < 16; s += chorus ? 1 : 2) drums.push({ step: base + s, type: 'hat', soft: s % 2 === 1 });
        if (b === 0 && chorus) drums.push({ step: base, type: 'crash' });
        if (last && (name === 'pre' || name === 'verse')) [12, 13, 14, 15].forEach(s => drums.push({ step: base + s, type: 'snare' }));
      }
      // 베이스: 8분 옥타브
      if (name !== 'intro' || b >= 2) {
        for (let s = 0; s < 16; s += 2) {
          const m = chord[0] - 24 + ((s / 2) % 2 === 1 && name !== 'verse' ? 12 : 0);
          bass.push({ start: base + s, len: 2, midi: m });
        }
      }
      // 아르페지오(후렴, 프리)
      if (name === 'chorus' || name === 'pre' || name === 'rush') {
        const pat = [0, 1, 2, 1];
        for (let s = 0; s < 16; s++) arp.push({ start: base + s, len: 1, midi: chord[pat[s % 4]] + 12 });
      }
    }
  }
  return { melody, drums, bass, arp, totalBars };
}

// 간단한 오실레이터 + 엔벨로프 합성
function renderVoiceNotes(out, notes, stepSec, opts) {
  const { wave, gain, attack = 0.004, release = 0.05, vibrato = 0, duty = 0.5 } = opts;
  for (const n of notes) {
    const t0 = n.start * stepSec;
    const dur = n.len * stepSec;
    const f = midiToHz(n.midi);
    const i0 = Math.floor(t0 * SR);
    const iLen = Math.floor((dur + release) * SR);
    let phase = 0;
    for (let i = 0; i < iLen && i0 + i < out.length; i++) {
      const t = i / SR;
      let env;
      if (t < attack) env = t / attack;
      else if (t < dur) env = 1 - 0.35 * Math.min(1, (t - attack) / Math.max(0.05, dur));
      else env = 0.65 * Math.max(0, 1 - (t - dur) / release);
      const vib = vibrato && t > 0.12 ? 1 + vibrato * Math.sin(2 * Math.PI * 5.5 * t) : 1;
      phase += f * vib / SR;
      phase -= Math.floor(phase);
      let s;
      if (wave === 'pulse') s = phase < duty ? 1 : -1;
      else if (wave === 'tri') s = 4 * Math.abs(phase - 0.5) - 1;
      else s = Math.sin(2 * Math.PI * phase);
      out[i0 + i] += s * env * gain;
    }
  }
}

function renderDrums(out, drums, stepSec, rng) {
  for (const d of drums) {
    const i0 = Math.floor(d.step * stepSec * SR);
    if (d.type === 'kick') {
      const len = Math.floor(0.16 * SR);
      let ph = 0;
      for (let i = 0; i < len && i0 + i < out.length; i++) {
        const t = i / SR;
        const f = 50 + 110 * Math.exp(-t * 35);
        ph += f / SR;
        out[i0 + i] += Math.sin(2 * Math.PI * ph) * Math.exp(-t * 18) * 0.75;
      }
    } else if (d.type === 'snare') {
      const len = Math.floor(0.14 * SR);
      let ph = 0, lp = 0;
      for (let i = 0; i < len && i0 + i < out.length; i++) {
        const t = i / SR;
        ph += 190 / SR;
        const n = rng() * 2 - 1;
        lp += 0.5 * (n - lp);
        out[i0 + i] += (lp * 0.45 * Math.exp(-t * 22) + Math.sin(2 * Math.PI * ph) * 0.25 * Math.exp(-t * 30));
      }
    } else if (d.type === 'hat') {
      const len = Math.floor(0.035 * SR);
      let prev = 0;
      const g = d.soft ? 0.07 : 0.13;
      for (let i = 0; i < len && i0 + i < out.length; i++) {
        const n = rng() * 2 - 1;
        const hp = n - prev; prev = n;
        out[i0 + i] += hp * g * Math.exp(-(i / SR) * 90);
      }
    } else if (d.type === 'crash') {
      const len = Math.floor(0.9 * SR);
      let prev = 0;
      for (let i = 0; i < len && i0 + i < out.length; i++) {
        const n = rng() * 2 - 1;
        const hp = n - prev; prev = n;
        out[i0 + i] += hp * 0.12 * Math.exp(-(i / SR) * 4);
      }
    }
  }
}

// 데모 곡을 합성해서 {sampleRate, data, duration, bpm} 반환
export function renderDemoSong(song) {
  const stepSec = 60 / song.bpm / 4;
  const arr = buildArrangement(song);
  const lead = 0.5; // 시작 전 여유(초)
  const totalSec = arr.totalBars * 16 * stepSec + 1.5;
  const out = new Float32Array(Math.ceil((totalSec + lead) * SR));
  const shift = (list) => list.map(n => ({ ...n, start: n.start + lead / stepSec }));
  const shiftD = (list) => list.map(n => ({ ...n, step: n.step + lead / stepSec }));
  const rng = mulberry32(song.seed * 7 + 1);
  renderVoiceNotes(out, shift(arr.melody), stepSec, { wave: 'pulse', duty: 0.25, gain: 0.22, vibrato: 0.006, release: 0.06 });
  renderVoiceNotes(out, shift(arr.bass), stepSec, { wave: 'tri', gain: 0.32, release: 0.02 });
  renderVoiceNotes(out, shift(arr.arp), stepSec, { wave: 'pulse', duty: 0.125, gain: 0.06, release: 0.01 });
  renderDrums(out, shiftD(arr.drums), stepSec, rng);
  // 노멀라이즈 + 소프트 클립
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * g * 1.2) * 0.85;
  return { sampleRate: SR, data: out, duration: out.length / SR, bpm: song.bpm, firstBeat: lead };
}
