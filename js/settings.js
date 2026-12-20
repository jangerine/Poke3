// 설정 (localStorage)
const KEY = 'pokerhythm-settings';

export const DEFAULTS = {
  keys: ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
  pad: [14, 12, 15, 2, 3, 1], // 게임패드 버튼 (← ↑ → X Y B)
  speed: 7.0,          // 노트 속도 (1~12)
  offset: 0,           // 오프셋(ms): 소리가 늦게 들리면 +
  autoLatency: true,   // 기기 출력 지연 자동 보정
  noteSize: 1.0,
  laneWidth: 1.0,
  laneOpacity: 0.8,
  bgDim: 0.6,
  musicVol: 0.8,
  sfxVol: 0.6,
  hitSound: true,
  showFastLate: true,
  showKeys: true,
  mirror: false,
  gameOver: false,     // 체력이 0이 되면 게임 오버
  effects: 2,          // 0 끔, 1 적게, 2 보통
  touchFlick: true,    // 터치에서 플릭은 밀어야 인정
  preview: true,       // 곡 선택 때 미리듣기
  judgeRaise: 0,       // 판정선을 화면 아래에서 몇 % 올릴지
  normalize: true,     // 곡마다 소리 크기 맞추기
  judgeLevel: 'normal', // 판정 범위: strict / normal / wide / widest
  judgeOffset: 0,      // 판정 타이밍 (ms, + 이면 늦게 쳐도 맞게)
  beatPulse: true,     // 박자에 맞춰 판정선 반짝이기
  laneCover: 0,        // 레인 위쪽 가리개 (%)
  laneRandom: false,   // 레인 순서 섞기
  theme: 'night',      // 화면 색 테마
  hitStyle: 'basic',   // 타격음 종류
  notePalette: 'basic', // 노트 색 (basic / clear)
  bigText: false,      // 메뉴 글자 크게
  showPace: true,      // 게임 중 최고 기록과 점수 차이
  landscape: true,     // 휴대폰에서 게임할 때 가로로
  stage: 'deep',       // 무대 모양: deep(깊은 원근) / classic(예전)
  bgStyle: 'pixel',    // 배경: pixel(도트 풍경) / stars(예전 별빛)
  bgScene: 'auto',     // 도트 풍경 종류
  pixelDim: 0.35,      // 도트 배경 어둡게
  lastSong: null,
  lastDiff: 'normal',
};

// 판정 범위 (초). 보통이 기본이고, 예전 기본값은 '엄격하게'예요.
export const JUDGE_LEVELS = {
  strict: { name: '엄격하게', perfect: 0.042, great: 0.083, good: 0.108, bad: 0.125 },
  normal: { name: '보통', perfect: 0.058, great: 0.105, good: 0.135, bad: 0.155 },
  wide:   { name: '넓게', perfect: 0.075, great: 0.13, good: 0.165, bad: 0.19 },
  widest: { name: '아주 넓게', perfect: 0.095, great: 0.16, good: 0.2, bad: 0.23 },
};

export function loadSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) {}
  const out = { ...DEFAULTS, ...s };
  // 예전 '판정 넓게' 설정 옮기기
  if (s.judgeLevel == null && s.judgeWide) out.judgeLevel = 'wide';
  delete out.judgeWide;
  if (!JUDGE_LEVELS[out.judgeLevel]) out.judgeLevel = 'normal';
  if (!Array.isArray(out.keys) || out.keys.length !== 6) out.keys = DEFAULTS.keys.slice();
  if (!Array.isArray(out.pad) || out.pad.length !== 6) out.pad = DEFAULTS.pad.slice();
  return out;
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
}
