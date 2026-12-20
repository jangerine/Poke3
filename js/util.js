// 공용 도우미 함수

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

export function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// UI가 멈추지 않도록 잠깐 양보
export const yieldUI = () => new Promise(r => setTimeout(r, 0));

export const DIFFS = [
  { key: 'easy', name: 'EASY', ko: '쉬움', color: '#5fd46a' },
  { key: 'normal', name: 'NORMAL', ko: '보통', color: '#4aa8ff' },
  { key: 'hard', name: 'HARD', ko: '어려움', color: '#ffb12a' },
  { key: 'expert', name: 'EXPERT', ko: '전문가', color: '#ff4d6d' },
  { key: 'master', name: 'MASTER', ko: '마스터', color: '#b24dff' },
];
