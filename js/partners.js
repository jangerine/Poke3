// 파트너 키우기: 사용자가 넣은 도트 사진(또는 기본 도트 모양)과 이름으로 파트너를 등록하고,
// 곡을 플레이하면 경험치와 친밀도가 올라 레벨이 오르고 스킬이 세져요.
// 포켓몬 그림이나 공식 이름, 능력치는 넣지 않아요. 이미지와 이름은 사용자가 정해요.

import { BUILTIN_PARTNERS } from './builtin-partners.js';

const KEY = 'pokerhythm-friends';   // 예전 '도트 친구'와 같은 저장 칸 (그대로 이어서 써요)
const TEAM_KEY = 'pokerhythm-team';
export const MAX_PARTNERS = 30; // 직접 등록하는 파트너 수 (기본 파트너는 따로)
export const TEAM_SIZE = 5;
export const MAX_LV = 50;

// 스킬: 곡 중간에 팀 순서대로 한 번씩 켜져요
export const SKILLS = {
  score: { name: '점수 업', icon: '★', color: '#ffd84a' },
  heal: { name: '회복', icon: '♥', color: '#7dffae' },
  judge: { name: '판정 도움', icon: '◎', color: '#7fd8ff' },
};
export function skillValue(p) {
  const lv = p.level || 1, bond = p.bond || 0, st = (p.star || 1) - 1;
  if (p.skill === 'heal') return { amount: Math.round(60 + st * 30 + lv * 3 + bond * 0.6), dur: 0 };
  if (p.skill === 'judge') return { dur: Math.round((4 + st * 0.8 + lv * 0.06 + bond * 0.01) * 10) / 10 };
  return { pct: Math.round(10 + st * 4 + lv * 0.4 + bond * 0.1), dur: 5 };
}
export function skillText(p) {
  const v = skillValue(p);
  if (p.skill === 'heal') return `체력을 ${v.amount} 채워요`;
  if (p.skill === 'judge') return `${v.dur}초 동안 GREAT도 PERFECT로 쳐 줘요`;
  return `${v.dur}초 동안 얻는 점수가 ${v.pct}% 늘어요`;
}
export const expToNext = (lv) => 40 + lv * 20;

function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

// 기본 파트너: 사용자가 영상용으로 만든 도트 그림 (js/builtin-partners.js)
const BUILTIN_URL = Object.fromEntries(BUILTIN_PARTNERS.map(b => [b.id, b.url]));
export const isBuiltin = (p) => !!(p && BUILTIN_URL[p.id]);
export const userCount = (list) => list.filter(p => !isBuiltin(p)).length;

export function loadPartners() {
  let a;
  try { a = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { a = []; }
  if (!Array.isArray(a)) a = [];
  a = a.filter(x => x && x.id && (x.url || BUILTIN_URL[x.id]));
  // 아직 없는 기본 파트너를 채워 넣어요 (직접 같은 이름으로 넣은 파트너가 있으면 건너뛰어요)
  const ids = new Set(a.map(x => x.id));
  const names = new Set(a.filter(x => !BUILTIN_URL[x.id]).map(x => (x.name || '').trim()));
  const joined = [];
  for (const b of BUILTIN_PARTNERS) {
    if (ids.has(b.id) || names.has(b.name)) continue;
    a.push({ id: b.id, name: b.name, star: b.star, owned: !!b.owned, ...(b.skill ? { skill: b.skill } : {}) });
    if (b.owned) joined.push(b.id);
  }
  const list = a.map((p, i) => ({
    ...p,
    url: BUILTIN_URL[p.id] || p.url,
    name: p.name || `친구 ${i + 1}`,
    level: Math.max(1, Math.min(MAX_LV, p.level | 0 || 1)),
    exp: Math.max(0, p.exp | 0),
    bond: Math.max(0, Math.min(100, p.bond | 0)),
    skill: SKILLS[p.skill] ? p.skill : ['score', 'heal', 'judge'][hash(p.id) % 3],
    plays: p.plays | 0,
    star: Math.max(1, Math.min(3, p.star | 0 || 1)),   // 희귀도 (사용자가 정해요)
    owned: p.owned !== false,                          // 예전에 넣은 친구는 이미 가진 것으로
  }));
  if (a.length !== ids.size) {
    // 새로 채운 기본 파트너를 저장하고, 처음부터 가진 파트너(준귤)는 팀 빈자리에 넣어요
    try {
      savePartners(list);
      const t = JSON.parse(localStorage.getItem(TEAM_KEY) || 'null');
      if (Array.isArray(t) && joined.length) saveTeam([...joined, ...t].slice(0, TEAM_SIZE));
    } catch (e) {}
  }
  return list;
}
// 기본 파트너의 그림은 게임 파일 안에 있으니 저장할 때 빼서 공간을 아껴요
export function savePartners(list) { localStorage.setItem(KEY, JSON.stringify(list.map(p => BUILTIN_URL[p.id] ? { ...p, url: undefined } : p))); }

export function loadTeam(list = loadPartners()) {
  let ids;
  try { ids = JSON.parse(localStorage.getItem(TEAM_KEY) || 'null'); } catch (e) { ids = null; }
  const have = new Set(list.filter(p => p.owned).map(p => p.id));
  if (!Array.isArray(ids)) ids = list.filter(p => p.owned).slice(0, TEAM_SIZE).map(p => p.id); // 처음에는 앞에서부터 5마리
  return ids.filter(id => have.has(id)).slice(0, TEAM_SIZE);
}
export function saveTeam(ids) { localStorage.setItem(TEAM_KEY, JSON.stringify(ids.slice(0, TEAM_SIZE))); }

// 경험치 주기: 레벨이 몇 오르는지 돌려줘요
export function addExp(p, amount) {
  const before = p.level;
  p.exp += Math.max(0, Math.round(amount));
  while (p.level < MAX_LV && p.exp >= expToNext(p.level)) { p.exp -= expToNext(p.level); p.level++; }
  if (p.level >= MAX_LV) p.exp = 0;
  return p.level - before;
}

// 한 판 끝난 뒤 팀이 받는 것: 친 노트 수, 난이도, 랭크, 풀콤보에 따라
export function playReward(res, diffIndex, rank) {
  const c = res.counts || {};
  const hits = (c.perfect || 0) + (c.great || 0) + (c.good || 0);
  let exp = hits * 0.5 * (1 + diffIndex * 0.25);
  // 중간에 그만둔 판(노트를 30%도 안 친 판)은 친 만큼만
  if (hits < (res.total || 0) * 0.3) return { exp: Math.round(exp), bond: 0 };
  if (!res.failed) exp += 20;
  if (rank === 'S') exp += 20; else if (rank === 'SS') exp += 40;
  if (res.fc) exp += 30;
  if (res.ap) exp += 30;
  const bond = res.failed ? 1 : 2 + (res.fc ? 2 : 0);
  return { exp: Math.round(exp), bond };
}

// 사진이 없을 때 쓰는 기본 도트 모양 (좌우 대칭 무늬, 아무 캐릭터도 아니에요)
export function makeBlob(seed) {
  let x = (hash(String(seed)) || 1);
  const r = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 10000) / 10000; };
  const N = 12, half = N / 2;
  const hue = Math.floor(r() * 360);
  const c = document.createElement('canvas'); c.width = N; c.height = N;
  const g = c.getContext('2d');
  const cells = [];
  for (let y = 0; y < N; y++) {
    cells.push([]);
    for (let xx = 0; xx < half; xx++) {
      const dy = (y - N * 0.55) / (N * 0.5), dx = (xx - half) / half;
      const inside = dx * dx + dy * dy < 0.9;
      cells[y].push(inside && (r() < 0.82 || Math.abs(dx) < 0.3));
    }
  }
  for (let y = 0; y < N; y++) for (let xx = 0; xx < half; xx++) {
    if (!cells[y][xx]) continue;
    const light = 45 + ((y + xx) % 3) * 6;
    g.fillStyle = `hsl(${hue},70%,${light}%)`;
    g.fillRect(xx, y, 1, 1); g.fillRect(N - 1 - xx, y, 1, 1);
  }
  // 눈 두 개
  g.fillStyle = '#1b1b2a';
  const ey = Math.floor(N * 0.5);
  g.fillRect(half - 3, ey, 1, 2); g.fillRect(half + 2, ey, 1, 2);
  return c.toDataURL('image/png');
}

// ---------- 보석과 뽑기 (게임 안 보석만 써요. 실제 돈은 쓰지 않아요) ----------
const WALLET_KEY = 'pokerhythm-wallet';
export const START_GEMS = 500;
export const COST_ONE = 50, COST_TEN = 500;
export const RATES = { 3: 0.03, 2: 0.17, 1: 0.8 };   // 별 3개 3%, 별 2개 17%, 별 1개 80%
export const PITY_STAR3 = 50;                        // 50번 동안 별 3개가 안 나오면 다음은 꼭 별 3개

export function loadWallet() {
  let w;
  try { w = JSON.parse(localStorage.getItem(WALLET_KEY) || 'null'); } catch (e) { w = null; }
  if (!w || typeof w !== 'object') w = { gems: START_GEMS, pity: 0, pulls: 0, firstClears: {}, earned: 0 };
  w.gems = Math.max(0, w.gems | 0); w.pity = w.pity | 0; w.pulls = w.pulls | 0;
  w.firstClears = w.firstClears && typeof w.firstClears === 'object' ? w.firstClears : {};
  return w;
}
export function saveWallet(w) { localStorage.setItem(WALLET_KEY, JSON.stringify(w)); }

// 클리어 보상: 난이도, 랭크, 풀콤보, 처음 클리어
const DIFF_GEMS = [10, 15, 20, 30, 40];
export function clearReward(res, diffIndex, rank, firstClear) {
  // 끝까지 한 판만 클리어로 쳐요 (체력이 다 떨어졌거나 중간에 그만두면 없음)
  const c = res.counts || {};
  const judged = (c.perfect || 0) + (c.great || 0) + (c.good || 0) + (c.bad || 0) + (c.miss || 0);
  if (res.failed || (res.life != null && res.life <= 0) || judged < (res.total || 0) * 0.9 || judged === 0) return { total: 0, parts: [] };
  const parts = [['클리어', DIFF_GEMS[diffIndex] ?? 10]];
  if (rank === 'SS') parts.push(['SS 랭크', 20]); else if (rank === 'S') parts.push(['S 랭크', 10]); else if (rank === 'A') parts.push(['A 랭크', 5]);
  if (res.ap) parts.push(['ALL PERFECT', 20]); else if (res.fc) parts.push(['FULL COMBO', 10]);
  if (firstClear) parts.push(['처음 클리어', 50]);
  return { total: parts.reduce((a, b) => a + b[1], 0), parts };
}

// 후보 안에서 실제로 있는 별만으로 확률을 다시 나눠요
export function poolRates(list) {
  const tiers = [3, 2, 1].filter(st => list.some(p => p.star === st));
  const sum = tiers.reduce((a, st) => a + RATES[st], 0) || 1;
  const out = {};
  for (const st of tiers) {
    const members = list.filter(p => p.star === st);
    out[st] = { rate: RATES[st] / sum, each: RATES[st] / sum / members.length, members };
  }
  return out;
}

// n번 뽑기: 10번 뽑기의 마지막 칸은 별 2개 이상, 별 3개는 50번마다 보장
export function pull(n, list, wallet, rnd = Math.random) {
  const rates = poolRates(list);
  const tiers = Object.keys(rates).map(Number).sort((a, b) => b - a);
  if (!tiers.length) return [];
  const results = [];
  for (let i = 0; i < n; i++) {
    let star;
    if (wallet.pity >= PITY_STAR3 - 1 && rates[3]) star = 3;
    else {
      let r = rnd(), acc = 0;
      star = tiers[tiers.length - 1];
      for (const st of tiers) { acc += rates[st].rate; if (r < acc) { star = st; break; } }
      if (n >= 10 && i === n - 1 && star < 2 && results.every(x => x.star < 2)) {
        const hi = tiers.filter(st => st >= 2);
        if (hi.length) star = hi[hi.length - 1] === 2 ? 2 : hi[0];
      }
    }
    wallet.pity = star === 3 ? 0 : wallet.pity + 1;
    wallet.pulls++;
    const members = rates[star].members;
    const p = members[Math.floor(rnd() * members.length)];
    const isNew = !p.owned;
    let dup = null;
    if (isNew) p.owned = true;
    else {
      // 이미 가진 파트너: 경험치와 친밀도로 바꿔요
      const ex = 100 * star, bd = 5;
      const lv0 = p.level;
      addExp(p, ex); p.bond = Math.min(100, (p.bond || 0) + bd);
      dup = { exp: ex, bond: bd, lvUp: p.level - lv0 };
    }
    results.push({ id: p.id, name: p.name, url: p.url, star, isNew, dup });
  }
  return results;
}
