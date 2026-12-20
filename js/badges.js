// 배지: 기록을 보고 그때그때 계산해요 (따로 저장하지 않아요)
const HARD_UP = ['hard', 'expert', 'master'];
const RANKS = ['SS', 'S', 'A', 'B', 'C', 'D', 'F'];
const atLeast = (r, want) => RANKS.indexOf(r) >= 0 && RANKS.indexOf(r) <= RANKS.indexOf(want);

export const BADGES = [
  { id: 'first', name: '트레이너 첫걸음', desc: '한 곡을 끝까지 하기', col: '#7fd0ff', ok: c => c.h.some(x => x.r !== 'F') },
  { id: 'fc', name: '첫 풀콤보', desc: '아무 곡이나 FULL COMBO', col: '#ff9de0', ok: c => c.h.some(x => x.fc) },
  { id: 'ap', name: '완벽한 한 판', desc: '아무 곡이나 ALL PERFECT', col: '#ffe066', ok: c => c.h.some(x => x.ap) },
  { id: 'hardS', name: '체육관 도전', desc: 'HARD 이상에서 S 랭크', col: '#ffb12a', ok: c => c.h.some(x => HARD_UP.includes(x.d) && atLeast(x.r, 'S')) },
  { id: 'expFC', name: '엑스퍼트 풀콤보', desc: 'EXPERT 이상에서 FULL COMBO', col: '#ff4d6d', ok: c => c.h.some(x => (x.d === 'expert' || x.d === 'master') && x.fc) },
  { id: 'master', name: '마스터 도전자', desc: 'MASTER를 끝까지 하기', col: '#b24dff', ok: c => c.h.some(x => x.d === 'master' && x.r !== 'F') },
  { id: 'c500', name: '500 콤보', desc: '한 판에 500 콤보', col: '#39d5ff', ok: c => c.h.some(x => (x.mc || 0) >= 500) },
  { id: 'songs10', name: '나만의 플레이리스트', desc: '곡 10개 넣기', col: '#5fd46a', ok: c => c.songs.filter(s => !s.demo).length >= 10 },
  { id: 'p100', name: '100판', desc: '모두 합쳐 100판 하기', col: '#4aa8ff', ok: c => c.h.length >= 100 },
  { id: 'hour', name: '한 시간 리듬', desc: '모두 합쳐 1시간 하기', col: '#9be15d', ok: c => c.h.reduce((a, x) => a + (x.sec || 0), 0) >= 3600 },
  { id: 'days7', name: '일주일 출석', desc: '서로 다른 7일 동안 하기', col: '#ffa36c', ok: c => new Set(c.h.map(x => new Date(x.t).toDateString())).size >= 7 },
  { id: 'daily1', name: '오늘의 도전 성공', desc: '오늘의 도전을 한 번 성공하기', col: '#ff7eb6', ok: c => (c.daily?.clearedTotal || 0) >= 1 },
  { id: 'daily7', name: '도전의 달인', desc: '오늘의 도전을 7번 성공하기', col: '#ffcf5c', ok: c => (c.daily?.clearedTotal || 0) >= 7 },
  { id: 'night', name: '밤샘 트레이너', desc: '새벽 0시~4시에 한 판 하기', col: '#8f8cff', ok: c => c.h.some(x => new Date(x.t).getHours() < 4) },
];

export function earnedBadges(ctx) {
  return new Set(BADGES.filter(b => { try { return b.ok(ctx); } catch (e) { return false; } }).map(b => b.id));
}

export function badgeHtml(b, on, small = false) {
  return `<div class="bdg${on ? ' on' : ''}${small ? ' sm' : ''}" style="--bc:${b.col}" title="${b.desc}"><i></i><b>${b.name}</b>${small ? '' : `<small>${b.desc}</small>`}</div>`;
}
