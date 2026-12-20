// 앱 전체 흐름: 타이틀 → 곡 선택 → 게임 → 결과
import { VERSION, VERSION_DATE } from './version.js';
import { createCloud } from './cloud.js';
import { BADGES, earnedBadges, badgeHtml } from './badges.js';
import { drawResult } from './resultimg.js';
import { makeSprite, SCENE_NAMES } from './pixelbg.js';
import * as PT from './partners.js';
import * as DB from './db.js';
import { DEMO_SONGS, renderDemoSong } from './synth.js';
import { generateAllCharts, generateChart, analyzeAudio, computeLevel, CHART_GEN, soloHolds } from './chartgen.js';
import { resumeCtx, getCtx, setVolumes, decodeArrayBuffer, monoData, loadSongBuffer, cacheBuffer, forgetBuffer, previewPlay, previewStop, scheduleClick, outputLatency, loudnessGain, setHitStyle, playHit } from './audio.js';
import { Game, rankOf, keyLabel, speedToApproach } from './game.js';
import { loadSettings, saveSettings, DEFAULTS, JUDGE_LEVELS } from './settings.js';
import { DIFFS, escapeHtml, formatTime, hashString, clamp, sleep } from './util.js';
import { openEditor } from './editor.js';

const $ = (s) => document.querySelector(s);
const S = { songs: [], sel: null, diff: 'normal', settings: loadSettings(), game: null, charts: {}, scores: {}, search: '', sort: 'added', group: '' };
S.diff = S.settings.lastDiff || 'normal';
window.__app = S; // 디버그용

// ---------- 공용 UI ----------
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
}
let toastT = 0;
export function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function busy(text, p) {
  const b = $('#busy');
  if (text == null) { b.classList.add('hidden'); return; }
  b.classList.remove('hidden');
  $('#busy-text').textContent = text;
  $('#busy-bar').style.width = `${Math.round((p || 0) * 100)}%`;
}
export function openModal(html, onMount) {
  const m = $('#modal');
  $('#modal-panel').innerHTML = html;
  m.classList.remove('hidden');
  if (onMount) onMount($('#modal-panel'));
}
export function closeModal() { $('#modal').classList.add('hidden'); $('#modal-panel').innerHTML = ''; }
$('#modal').addEventListener('pointerdown', (e) => { if (e.target.id === 'modal' && !$('#modal-panel').querySelector('[data-sticky]')) closeModal(); });

export function confirmBox(text, okLabel = '확인', danger = false) {
  return new Promise(resolve => {
    openModal(`<h3>확인</h3><p>${escapeHtml(text)}</p><div class="modal-actions"><button class="btn" data-a="no">취소</button><button class="btn ${danger ? 'danger' : 'primary'}" data-a="yes">${escapeHtml(okLabel)}</button></div>`, (p) => {
      p.querySelector('[data-a=no]').onclick = () => { closeModal(); resolve(false); };
      p.querySelector('[data-a=yes]').onclick = () => { closeModal(); resolve(true); };
    });
  });
}

function applyVolumes() { setVolumes(S.settings.musicVol, S.settings.sfxVol); setHitStyle(S.settings.hitStyle); }
function persist() { saveSettings(S.settings); }
const THEMES = [['night', '밤하늘 (기본)', '#0b0e2a'], ['fire', '불꽃', '#200a08'], ['water', '물', '#061530'], ['grass', '풀', '#07200f'], ['electric', '전기', '#1d1806'], ['psychic', '에스퍼', '#220a22'], ['ghost', '고스트', '#0e0a22']];
function applyTheme() {
  const t = S.settings.theme || 'night';
  if (t === 'night') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  const col = (THEMES.find(x => x[0] === t) || THEMES[0])[2];
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', col);
  document.documentElement.classList.toggle('big-text', !!S.settings.bigText);
}

// ---------- 데이터 ----------
async function loadAll() {
  S.songs = await DB.all('songs');
  const charts = await DB.all('charts');
  S.charts = {};
  for (const c of charts) S.charts[c.id] = c;
  for (const c of Object.values(S.charts)) {
    // 예전 자동 채보(4 미만): 롱노트 중 다른 노트 빼기. 넓은 노트와 슬라이드는 '채보 다시 만들기'로 생겨요
    if (c.custom || (c.gen || 1) >= 4 || c.solo || !Array.isArray(c.notes)) continue;
    const fixed = soloHolds(c.notes);
    c.notes = fixed; c.level = computeLevel(fixed, c.diff); c.solo = true;
    await DB.put('charts', c);
  }
  const scores = await DB.all('scores');
  S.scores = {};
  for (const sc of scores) S.scores[sc.id] = sc;
}

async function saveCharts(songId, charts, keepCustom = true) {
  for (const d of DIFFS) {
    const id = DB.chartId(songId, d.key);
    const old = S.charts[id];
    if (keepCustom && old && old.custom) continue;
    const rec = { id, songId, diff: d.key, level: charts[d.key].level, notes: charts[d.key].notes, custom: false, gen: CHART_GEN, updatedAt: Date.now() };
    await DB.put('charts', rec);
    S.charts[id] = rec;
  }
}

async function ensureDemos() {
  let i = 0;
  for (const def of DEMO_SONGS) {
    i++;
    const have = S.songs.find(s => s.id === def.id);
    const hasCharts = DIFFS.every(d => { const c = S.charts[DB.chartId(def.id, d.key)]; return c && (c.custom || (c.gen || 1) >= CHART_GEN); });
    if (have && hasCharts) continue;
    busy(`데모 곡 준비 중 (${i}/${DEMO_SONGS.length})`, 0);
    await sleep(30);
    const r = renderDemoSong(def);
    const res = await generateAllCharts(r.data, r.sampleRate, def.id, { onProgress: p => busy(`데모 곡 준비 중 (${i}/${DEMO_SONGS.length})`, p) });
    const song = have || { id: def.id, title: def.title, artist: def.artist, demo: true, createdAt: i, hue: def.hue, offset: 0, plays: 0 };
    Object.assign(song, { bpm: res.bpm, beats: res.beats, downPhase: res.downPhase, duration: res.duration });
    await DB.put('songs', song);
    if (!have) S.songs.push(song);
    await saveCharts(def.id, res.charts);
  }
  busy(null);
}

// 판정 범위 이름 (보통이 아니면 결과에 표시)
function judgeTag() {
  const k = S.settings.judgeLevel || 'normal';
  return k === 'normal' ? '' : '판정 ' + JUDGE_LEVELS[k].name;
}

// ---------- 곡 추가 ----------
async function fileSongId(file) {
  return 'song-' + hashString(`${file.name}|${file.size}`).toString(36);
}

export async function importFiles(files) {
  const list = [...files].filter(f => f.type.startsWith('audio/') || /\.(mp3|ogg|wav|m4a|flac|aac|opus|webm)$/i.test(f.name));
  if (!list.length) { toast('음악 파일만 넣을 수 있어요'); return; }
  await resumeCtx();
  let lastId = null;
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    const name = f.name.replace(/\.[^.]+$/, '');
    const label = list.length > 1 ? `(${i + 1}/${list.length}) ` : '';
    try {
      busy(`${label}‘${name}’ 불러오는 중`, 0.02);
      const ab = await f.arrayBuffer();
      const tags = readId3(ab);
      const buffer = await decodeArrayBuffer(ab.slice(0));
      const id = await fileSongId(f);
      busy(`${label}‘${name}’ 박자 분석 중`, 0.05);
      const res = await generateAllCharts(monoData(buffer), buffer.sampleRate, id, { onProgress: p => busy(`${label}‘${name}’ 박자 분석 중`, 0.05 + p * 0.95) });
      const old = S.songs.find(s => s.id === id);
      const song = old || { id, createdAt: Date.now(), offset: 0, plays: 0, hue: hashString(id) % 360 };
      const pend = !old && loadPendingMeta()[id];
      const guess = guessFromName(name);
      Object.assign(song, {
        title: old?.title || tags.title || guess.title, artist: old?.artist || tags.artist || guess.artist || '',
        audio: f, audioType: f.type, fileName: f.name,
        bpm: res.bpm, beats: res.beats, downPhase: res.downPhase, duration: res.duration,
        gain: loudnessGain(buffer),
      });
      // 앨범 이름이 있으면 처음 넣을 때 묶음으로 써요 (나중에 곡 정보에서 바꿀 수 있어요)
      if (!old && !song.group && tags.album) song.group = tags.album.trim().slice(0, 40);
      if (pend) { applySongMeta(song, pend); const pm = loadPendingMeta(); delete pm[id]; savePendingMeta(pm); }
      if (!song.jacket && tags.picture) song.jacket = await resizeImage(tags.picture, 512, true).catch(() => null);
      await DB.put('songs', song);
      if (!old) S.songs.push(song);
      await saveCharts(id, res.charts);
      cacheBuffer(id, buffer);
      lastId = id;
    } catch (e) {
      console.error(e);
      busy(null);
      toast(`‘${name}’ 파일을 읽지 못했어요. 다른 형식(mp3, ogg, wav)으로 해 보세요.`, 4000);
    }
  }
  busy(null);
  if (lastId) { S.sel = lastId; renderList(); renderDetail(); toast('곡을 추가했어요. 채보 5개가 자동으로 만들어졌어요.'); }
}

// 파일 이름에서 제목과 가수 짐작하기: "01. 가수 - 제목", "가수_-_제목" 등
export function guessFromName(name) {
  let n = name.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/^(\d{1,3}|track\s*\d{1,3})\s*[.)\-:]?\s+/i, '').trim();
  const m = n.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { title: n || name, artist: '' };
}

// ID3v2 태그에서 제목/가수/앨범/앨범 사진 읽기 (mp3)
function readId3(ab) {
  const out = {};
  try {
    const b = new Uint8Array(ab);
    if (b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return out;
    const ver = b[3];
    const size = (b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9];
    let p = 10;
    const end = Math.min(b.length, 10 + size);
    const dec = (enc, bytes) => {
      try {
        if (enc === 1 || enc === 2) return new TextDecoder(enc === 1 ? 'utf-16' : 'utf-16be').decode(bytes).replace(/\0/g, '').trim();
        if (enc === 3) return new TextDecoder('utf-8').decode(bytes).replace(/\0/g, '').trim();
        // latin1 이지만 한국 mp3는 cp949인 경우가 많음
        try { return new TextDecoder('euc-kr').decode(bytes).replace(/\0/g, '').trim(); } catch (e) { return String.fromCharCode(...bytes).replace(/\0/g, '').trim(); }
      } catch (e) { return ''; }
    };
    while (p + 10 < end) {
      const idf = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      if (!/^[A-Z0-9]{4}$/.test(idf)) break;
      const fs = ver === 4 ? ((b[p + 4] << 21) | (b[p + 5] << 14) | (b[p + 6] << 7) | b[p + 7]) : ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]);
      const data = b.subarray(p + 10, p + 10 + fs);
      if (idf === 'TIT2') out.title = dec(data[0], data.subarray(1));
      else if (idf === 'TPE1') out.artist = dec(data[0], data.subarray(1));
      else if (idf === 'TALB') out.album = dec(data[0], data.subarray(1));
      else if (idf === 'APIC' && !out.picture) {
        const enc = data[0];
        let q = 1;
        let mimeEnd = q; while (mimeEnd < data.length && data[mimeEnd] !== 0) mimeEnd++;
        const mime = String.fromCharCode(...data.subarray(q, mimeEnd)) || 'image/jpeg';
        q = mimeEnd + 2; // 0 + 사진 종류
        if (enc === 1 || enc === 2) { while (q + 1 < data.length && !(data[q] === 0 && data[q + 1] === 0)) q += 2; q += 2; }
        else { while (q < data.length && data[q] !== 0) q++; q += 1; }
        out.picture = new Blob([data.slice(q)], { type: mime.includes('/') ? mime : 'image/' + mime.toLowerCase() });
      }
      p += 10 + fs;
    }
  } catch (e) {}
  return out;
}

export async function resizeImage(blob, max, square, type = 'image/jpeg') {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    let sw = img.width, sh = img.height, sx = 0, sy = 0;
    if (square) { const m = Math.min(sw, sh); sx = (sw - m) / 2; sy = (sh - m) / 2; sw = sh = m; }
    const s = Math.min(1, max / Math.max(sw, sh));
    const cv = document.createElement('canvas');
    cv.width = Math.round(sw * s); cv.height = Math.round(sh * s);
    cv.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    return await new Promise(res => cv.toBlob(res, type, 0.88));
  } finally { URL.revokeObjectURL(url); }
}

// ---------- 곡 목록 ----------
const urlCache = new Map();
function blobUrl(key, blob) {
  if (!blob) return null;
  const c = urlCache.get(key);
  if (c && c.blob === blob) return c.url;
  if (c) URL.revokeObjectURL(c.url);
  const url = URL.createObjectURL(blob);
  urlCache.set(key, { blob, url });
  return url;
}
function jacketHtml(song, big = false) {
  const url = blobUrl('j:' + song.id, song.jacket);
  const hue = song.hue ?? 220;
  const style = url ? `background-image:url('${url}')` : `background:linear-gradient(135deg,hsl(${hue},80%,58%),hsl(${(hue + 60) % 360},75%,38%))`;
  const letter = url ? '' : escapeHtml((song.title || '?').trim().charAt(0));
  return `<div class="jacket${big ? ' big' : ''}" style="${style}">${letter}</div>`;
}
function bestOf(songId, diff) { return S.scores[DB.chartId(songId, diff)]; }

function sortedSongs() {
  let list = S.songs.slice();
  const q = S.search.trim().toLowerCase();
  if (q) list = list.filter(s => (s.title + ' ' + (s.artist || '') + ' ' + (s.group || '')).toLowerCase().includes(q));
  if (S.group) list = list.filter(s => (s.group || '') === S.group);
  const k = S.sort;
  if (k === 'fav') list = list.filter(s => s.fav);
  const lvOf = (s) => S.charts[DB.chartId(s.id, S.diff)]?.level ?? 0;
  list.sort((a, b) => k === 'title' ? a.title.localeCompare(b.title, 'ko')
    : k === 'bpm' ? (a.bpm || 0) - (b.bpm || 0)
    : k === 'played' ? (b.plays || 0) - (a.plays || 0)
    : k === 'level' ? lvOf(a) - lvOf(b) || a.title.localeCompare(b.title, 'ko')
    : (a.createdAt || 0) - (b.createdAt || 0));
  return list;
}

// 백업에서 가져온 곡 정보 (음악 파일은 백업에 없어서 같은 곡을 다시 넣을 때 붙여요)
const PENDING_KEY = 'pokerhythm-pendingmeta';
function loadPendingMeta() { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '{}') || {}; } catch (e) { return {}; } }
function savePendingMeta(m) { try { localStorage.setItem(PENDING_KEY, JSON.stringify(m)); } catch (e) {} }
function applySongMeta(s, meta) {
  if (meta.title) s.title = meta.title;
  if (meta.artist != null) s.artist = meta.artist;
  if (meta.offset != null) s.offset = meta.offset;
  if (meta.fav != null) s.fav = !!meta.fav;
  if (meta.group) s.group = meta.group;
  if (meta.endAt) s.endAt = meta.endAt;
  if (meta.previewStart != null) s.previewStart = meta.previewStart;
  if (meta.plays != null) s.plays = Math.max(s.plays || 0, meta.plays);
}

// 파트너 사진: 작게 줄여서 브라우저에 저장해요 (투명 배경 그대로)
const PARTNER_KEY = 'pokerhythm-partner';
async function loadPartner() {
  if (S.partnerImg !== undefined) return S.partnerImg;
  const url = (() => { try { return localStorage.getItem(PARTNER_KEY); } catch (e) { return null; } })();
  if (!url) { S.partnerImg = null; return null; }
  const img = new Image();
  await new Promise(r => { img.onload = r; img.onerror = r; img.src = url; setTimeout(r, 2000); });
  S.partnerImg = img.width ? img : null;
  return S.partnerImg;
}
async function setPartnerFile(file) {
  const blob = await resizeImage(file, 256, false, 'image/png');
  const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
  localStorage.setItem(PARTNER_KEY, url);
  S.partnerImg = undefined;
  return loadPartner();
}
function clearPartner() { try { localStorage.removeItem(PARTNER_KEY); } catch (e) {} S.partnerImg = null; }

// 도트 친구: 배경 풀밭에 서는 사용자의 도트 포켓몬 사진 (여러 장, 곡마다 고르기)
const MAX_FRIENDS = PT.MAX_PARTNERS;
function loadFriendList() { return PT.loadPartners(); }
function saveFriendList(a) { PT.savePartners(a); }
function newPartnerId() { return 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
async function addFriendFiles(files, star = 1) {
  const list = loadFriendList();
  let added = 0;
  for (const f of [...files]) {
    if (PT.userCount(list) >= MAX_FRIENDS) { toast(`직접 등록하는 파트너는 ${MAX_FRIENDS}마리까지예요`); break; }
    if (!/^image\//.test(f.type || '') && !/\.(png|gif|webp|jpe?g|bmp)$/i.test(f.name || '')) continue;
    busy(`사진 등록 중 (${added + 1})`, 0.3);
    const url = URL.createObjectURL(f);
    const img = new Image();
    await new Promise(r => { img.onload = r; img.onerror = r; img.src = url; setTimeout(r, 4000); });
    URL.revokeObjectURL(url);
    if (!img.width) { toast('읽을 수 없는 사진이 있어요'); continue; }
    try {
      // 파일 이름으로 이름 짓기: 확장자, 앞 번호(025_ 같은 것), 밑줄 빼기
      const nm = (f.name || '').replace(/\.[^.]+$/, '').replace(/^[#\s]*\d{1,4}[\s._-]+/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 16);
      list.push({ id: newPartnerId(), url: makeSprite(img), name: nm || `친구 ${list.length + 1}`, star, owned: false });
      saveFriendList(list); added++;
    } catch (e) { toast('사진을 저장하지 못했어요. 더 작은 사진으로 해 보세요'); list.pop(); break; }
  }
  busy(null);
  return added;
}
async function friendImages(song) {
  // 가진 파트너 그림만 한꺼번에 읽어 두고 다시 쓰지 않아요 (id마다 그림은 바뀌지 않아요)
  S.friendImgs = S.friendImgs || {};
  const all = loadFriendList();
  await Promise.all(all.filter(fr => fr.owned && !S.friendImgs[fr.id]).map(fr => new Promise(r => {
    const img = new Image();
    const done = () => { if (img.width) S.friendImgs[fr.id] = img; r(); };
    img.onload = done; img.onerror = done; img.src = fr.url; setTimeout(done, 2000);
  })));
  const team = PT.loadTeam(all);
  const owned = new Set(all.filter(p => p.owned).map(p => p.id));
  const ids = (Array.isArray(song?.friends) ? song.friends : team.length ? team : [...owned]).filter(id => owned.has(id));
  return ids.map(id => S.friendImgs[id]).filter(Boolean);
}
function friendGridHtml(sel) {
  const list = loadFriendList().filter(f => f.owned);
  if (!list.length) return '<p class="muted small">아직 친구 사진이 없어요.</p>';
  return `<div class="friend-grid">${list.map(f => `<label class="friend${sel ? '' : ' del'}"><img src="${f.url}" alt="">${sel ? `<input type="checkbox" data-fid="${f.id}" ${sel(f.id) ? 'checked' : ''}>` : `<button class="fr-x" data-fx="${f.id}" aria-label="빼기">×</button>`}</label>`).join('')}</div>`;
}

// ---------- 오늘의 도전: 날짜마다 곡, 난이도, 조건이 정해져요 ----------
const DAILY_KEY = 'pokerhythm-daily';
const DAILY_MODS = [
  { k: 'none', name: '조건 없음', set: {} },
  { k: 'mirror', name: '좌우 반전', set: { mirror: true } },
  { k: 'random', name: '레인 섞기', set: { laneRandom: true } },
  { k: 'cover', name: '레인 가리개 30%', set: { laneCover: 30 } },
  { k: 'fast', name: '노트 속도 +2', set: { speedAdd: 2 } },
];
function todayKey() { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
function loadDaily() { try { return JSON.parse(localStorage.getItem(DAILY_KEY) || '{}') || {}; } catch (e) { return {}; } }
function saveDaily(v) { try { localStorage.setItem(DAILY_KEY, JSON.stringify(v)); } catch (e) {} }
function todayChallenge() {
  const songs = S.songs.filter(s => S.charts[DB.chartId(s.id, 'normal')]?.notes?.length).sort((a, b) => a.id < b.id ? -1 : 1);
  if (!songs.length) return null;
  const day = todayKey();
  const h = hashString('daily:' + day);
  const song = songs[h % songs.length];
  const diffs = ['normal', 'hard', 'hard', 'expert'];
  let diff = diffs[(h >>> 8) % diffs.length];
  if (!S.charts[DB.chartId(song.id, diff)]?.notes?.length) diff = 'normal';
  const mod = DAILY_MODS[(h >>> 16) % DAILY_MODS.length];
  return { day, song, diff, mod };
}
function renderDaily() {
  const el = $('#daily');
  if (!el) return;
  const ch = todayChallenge();
  if (!ch) { el.classList.add('hidden'); return; }
  const st = loadDaily();
  const rec = st.days?.[ch.day];
  const d = DIFFS.find(x => x.key === ch.diff);
  el.classList.remove('hidden');
  el.innerHTML = `<div class="daily-head"><b>오늘의 도전</b>${rec?.cleared ? '<span class="badge fc sm">성공</span>' : ''}<span class="muted small">A 랭크 이상이면 성공</span></div>
    <div class="daily-body"><span class="daily-t">${escapeHtml(ch.song.title)}</span> <span style="color:${d.color}">${d.name}</span> · ${ch.mod.name}${rec ? ` · <span class="muted">최고 ${rec.best.toLocaleString()} (${rec.tries}번)</span>` : ''}</div>
    <button class="btn sm primary" id="daily-go">도전하기</button>`;
  $('#daily-go').onclick = () => { S.sel = ch.song.id; S.diff = ch.diff; renderList(); renderDetail(); startGame({ challenge: ch }); };
}
function recordDaily(ch, res) {
  const st = loadDaily();
  st.days = st.days || {};
  const rec = st.days[ch.day] || { song: ch.song.id, diff: ch.diff, best: 0, tries: 0, cleared: false };
  rec.tries++;
  if (!res.failed) rec.best = Math.max(rec.best, res.score);
  const was = rec.cleared;
  if (!res.failed && ['SS', 'S', 'A'].includes(rankOf(res.score))) rec.cleared = true;
  st.days[ch.day] = rec;
  // 오래된 날은 60일만 남겨요
  const keys = Object.keys(st.days);
  if (keys.length > 60) keys.slice(0, keys.length - 60).forEach(k => delete st.days[k]);
  st.clearedTotal = Object.values(st.days).filter(x => x.cleared).length + (st.clearedOld || 0);
  saveDaily(st);
  return { rec, newlyCleared: rec.cleared && !was };
}

function allGroups() {
  return [...new Set(S.songs.map(s => s.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
}
function renderGroups() {
  const el = $('#song-group');
  if (!el) return;
  const gs = allGroups();
  if (S.group && !gs.includes(S.group)) S.group = '';
  el.classList.toggle('hidden', !gs.length);
  el.innerHTML = `<option value="">모든 묶음</option>` + gs.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
  el.value = S.group || '';
}

function renderList() {
  renderGroups();
  renderDaily();
  const ul = $('#song-list');
  const list = sortedSongs();
  if (!S.sel && list.length) S.sel = list[0].id;
  ul.innerHTML = list.map(s => {
    const b = bestOf(s.id, S.diff);
    return `<li class="song-item${s.id === S.sel ? ' sel' : ''}" data-id="${escapeHtml(s.id)}" tabindex="0">
      ${jacketHtml(s)}
      <div class="meta"><div class="t">${escapeHtml(s.title)}</div><div class="a">${escapeHtml(s.artist || '아티스트 미상')} · BPM ${Math.round(s.bpm || 0)}</div></div>
      <div class="best">${b ? rankOf(b.score) : ''}</div>
      <button class="fav${s.fav ? ' on' : ''}" data-fav="${escapeHtml(s.id)}" title="즐겨찾기" aria-label="즐겨찾기">${s.fav ? '★' : '☆'}</button></li>`;
  }).join('') || (S.sort === 'fav' ? '<li class="muted small" style="padding:12px">즐겨찾기한 곡이 없어요. 곡 옆의 ☆을 눌러 보세요.</li>' : '<li class="muted small" style="padding:12px">아직 곡이 없어요. 위의 ‘곡 추가’로 음악 파일을 넣어 주세요.</li>');
}

$('#song-list').addEventListener('click', async (e) => {
  const fb = e.target.closest('[data-fav]');
  if (fb) {
    e.stopPropagation();
    const s = S.songs.find(x => x.id === fb.dataset.fav);
    if (s) { s.fav = !s.fav; await DB.put('songs', s); renderList(); }
    return;
  }
  const li = e.target.closest('.song-item');
  if (!li) return;
  selectSong(li.dataset.id);
});
$('#song-list').addEventListener('keydown', (e) => {
  if (e.target.matches?.('[data-fav]')) return;
  if (e.key === 'Enter') { const li = e.target.closest('.song-item'); if (li) { if (S.sel === li.dataset.id) startGame(); else selectSong(li.dataset.id); } }
});
$('#song-search').addEventListener('input', (e) => { S.search = e.target.value; renderList(); });
$('#song-sort').addEventListener('change', (e) => { S.sort = e.target.value; renderList(); });
$('#song-group').addEventListener('change', (e) => { S.group = e.target.value; renderList(); });
$('#btn-random').onclick = () => {
  const list = sortedSongs().filter(s => s.id !== S.sel);
  if (!list.length) { toast('고를 곡이 없어요'); return; }
  const n = list[Math.floor(Math.random() * list.length)];
  selectSong(n.id);
  document.querySelector(`.song-item[data-id="${CSS.escape(n.id)}"]`)?.scrollIntoView?.({ block: 'nearest' });
};

let previewToken = 0;
async function selectSong(id) {
  S.sel = id;
  S.settings.lastSong = id; persist();
  renderList(); renderDetail();
  const song = S.songs.find(s => s.id === id);
  const tk = ++previewToken;
  previewStop();
  if (!song || !S.settings.preview) return;
  try {
    const buf = await loadSongBuffer(song);
    if (tk !== previewToken || !$('#scr-select').classList.contains('active')) return;
    const start = song.previewStart ?? Math.max(0, Math.min(buf.duration - 15, buf.duration * 0.35));
    if (song.gain == null) { song.gain = loudnessGain(buf); DB.put('songs', song); }
    previewPlay(buf, start, 14, S.settings.normalize === false ? 1 : song.gain);
  } catch (e) { console.warn(e); }
}

function renderDetail() {
  const el = $('#song-detail');
  const song = S.songs.find(s => s.id === S.sel);
  if (!song) { el.innerHTML = '<div class="empty-detail"><p>곡을 골라 주세요.</p></div>'; return; }
  const chart = S.charts[DB.chartId(song.id, S.diff)];
  const best = bestOf(song.id, S.diff);
  const diffsHtml = DIFFS.map(d => {
    const c = S.charts[DB.chartId(song.id, d.key)];
    const b = bestOf(song.id, d.key);
    const mark = b ? (b.ap ? 'ALL PERFECT' : b.fc ? 'FULL COMBO' : rankOf(b.score)) : '';
    return `<button class="diff${d.key === S.diff ? ' sel' : ''}" data-d="${d.key}" style="background:${d.color}33;border-color:${d.key === S.diff ? '#fff' : d.color + '66'}">
      <div class="n" style="color:${d.color}">${d.name}</div><div class="lv">${c ? c.level : '-'}</div><div class="mark">${mark}</div></button>`;
  }).join('');
  el.innerHTML = `
    <div class="detail-head">
      ${jacketHtml(song, true)}
      <div class="info">
        <h3>${escapeHtml(song.title)}</h3>
        <div class="muted">${escapeHtml(song.artist || '아티스트 미상')}</div>
        <div class="chips" style="margin-top:10px">
          <span>BPM ${Math.round(song.bpm || 0)}</span><span>${formatTime(song.duration)}</span>
          <span>노트 ${chart ? chart.notes.length : 0}개</span>${chart?.custom ? '<span>직접 편집한 채보</span>' : '<span>자동 채보</span>'}
          ${song.endAt ? `<span>${formatTime(song.endAt)}까지</span>` : ''}${song.demo ? '<span>데모 곡</span>' : ''}${song.group ? `<span>${escapeHtml(song.group)}</span>` : ''}
        </div>
        ${chart && !chart.custom && (chart.gen || 1) < CHART_GEN ? '<button class="btn sm" data-a="regen" style="margin-top:8px">넓은 노트와 슬라이드가 들어간 새 채보로 다시 만들기</button>' : ''}
      </div>
    </div>
    <div class="diffs">${diffsHtml}</div>
    <div class="best-box">
      <div><small>최고 점수</small><b>${best ? best.score.toLocaleString() : '-'}</b></div>
      <div><small>랭크</small><b>${best ? rankOf(best.score) + (best.ap ? ' · AP' : best.fc ? ' · FC' : '') : '-'}</b></div>
      <div><small>최대 콤보 · 플레이</small><b>${best ? best.maxCombo : '-'} · ${best?.plays || 0}회</b></div>
    </div>
    ${chart ? flowHtml(song, chart) : ''}
    ${trendHtml(song.id, S.diff)}
    <div class="play-row">
      <button class="btn big primary" data-a="play">플레이</button>
      <button class="btn big" data-a="auto">자동 플레이 보기</button>
    </div>
    <div class="sub-row">
      <button class="btn sm" data-a="practice">연습 모드</button>
      <button class="btn sm" data-a="edit">채보 편집</button>
      <button class="btn sm" data-a="info">곡 정보 · 사진</button>
      <button class="btn sm" data-a="medley">메들리</button>
    </div>
    <div class="quick-set">
      <span class="qs-item"><small>노트 속도</small><button class="btn sm" data-q="sp-">−</button><b id="qs-speed">${S.settings.speed.toFixed(1)}</b><button class="btn sm" data-q="sp+">+</button></span>
      <span class="qs-item"><small>판정</small><select id="qs-judge">${Object.entries(JUDGE_LEVELS).map(([k, v]) => `<option value="${k}"${(S.settings.judgeLevel || 'normal') === k ? ' selected' : ''}>${v.name}</option>`).join('')}</select></span>
      <span class="qs-item"><small>판정 타이밍</small><button class="btn sm" data-q="jo-">−</button><b id="qs-jo">${(S.settings.judgeOffset || 0) > 0 ? '+' : ''}${S.settings.judgeOffset || 0}ms</b><button class="btn sm" data-q="jo+">+</button></span>
    </div>
    <p class="muted small">키: ${S.settings.keys.map(keyLabel).join(' ')} · 오프셋 ${S.settings.offset + (song.offset || 0)}ms</p>`;
  el.querySelectorAll('.diff').forEach(b => b.onclick = () => { S.diff = b.dataset.d; S.settings.lastDiff = S.diff; persist(); renderDetail(); renderList(); });
  el.querySelector('[data-a=play]').onclick = () => startGame();
  el.querySelector('[data-a=auto]').onclick = () => startGame({ auto: true });
  el.querySelector('[data-a=practice]').onclick = () => practiceDialog(song);
  el.querySelector('[data-a=edit]').onclick = () => editChart(song);
  el.querySelector('[data-a=info]').onclick = () => songInfoDialog(song);
  el.querySelector('[data-a=medley]').onclick = () => medleyDialog(song);
  // 빠른 조절: 노트 속도, 판정 범위, 판정 타이밍
  el.querySelectorAll('[data-q]').forEach(b => b.onclick = () => {
    const q = b.dataset.q, st = S.settings;
    if (q === 'sp-' || q === 'sp+') {
      st.speed = Math.round(Math.min(12, Math.max(1, st.speed + (q === 'sp+' ? 0.5 : -0.5))) * 10) / 10;
      el.querySelector('#qs-speed').textContent = st.speed.toFixed(1);
    } else {
      st.judgeOffset = Math.min(100, Math.max(-100, (st.judgeOffset || 0) + (q === 'jo+' ? 5 : -5)));
      el.querySelector('#qs-jo').textContent = `${st.judgeOffset > 0 ? '+' : ''}${st.judgeOffset}ms`;
    }
    persist();
  });
  el.querySelector('#qs-judge').onchange = (e) => { S.settings.judgeLevel = e.target.value; persist(); };
  const rg = el.querySelector('[data-a=regen]');
  if (rg) rg.onclick = () => regenerate(song, null);
  // 채보 흐름 그래프에서 누른 곳부터 연습
  const fl = el.querySelector('svg.flow-g');
  if (fl) fl.onclick = (e) => {
    const r = fl.getBoundingClientRect();
    const dur = Math.floor(song.endAt || song.duration || 60);
    const at = Math.max(0, Math.min(dur - 5, Math.floor(((e.clientX - r.left) / (r.width || 1)) * dur) - 2));
    S.practiceMem = S.practiceMem || {};
    const old = S.practiceMem[song.id] || { rate: 1, loop: true };
    S.practiceMem[song.id] = { start: at, end: Math.min(dur, at + 15), rate: old.rate || 1, loop: old.loop ?? true };
    practiceDialog(song);
  };
}

// 채보 흐름: 시간에 따라 노트가 얼마나 몰리는지 막대로 보여줘요
function flowHtml(song, chart) {
  const dur = song.endAt || song.duration || (chart.notes.length ? chart.notes[chart.notes.length - 1].t + 2 : 60);
  if (!chart.notes.length || dur <= 0) return '';
  const nb = 60, bw = dur / nb;
  const bins = new Array(nb).fill(0), hold = new Array(nb).fill(0), flick = new Array(nb).fill(0);
  for (const n of chart.notes) {
    const i = Math.min(nb - 1, Math.max(0, Math.floor(n.t / bw)));
    bins[i]++; if (n.type === 'hold') hold[i]++; if (n.type === 'flick') flick[i]++;
  }
  const max = Math.max(...bins, 1);
  let peak = 0; bins.forEach((v, i) => { if (v > bins[peak]) peak = i; });
  const bars = bins.map((v, i) => {
    const h = Math.round((v / max) * 40), x = i * 5;
    const col = i === peak ? '#ff5fae' : flick[i] > v * 0.3 ? '#d68bff' : hold[i] > v * 0.3 ? '#5dff9b' : '#7fd8ff';
    return v ? `<rect x="${x}" y="${44 - h}" width="4" height="${h}" rx="1" fill="${col}"/>` : '';
  }).join('');
  const nps = (bins[peak] / bw).toFixed(1);
  return `<div class="flow"><div class="flow-head"><small>채보 흐름</small><small class="muted">가장 바쁜 곳 ${formatTime(peak * bw)} (1초에 ${nps}개) · 누르면 그 부분 연습</small></div>
    <svg class="flow-g" viewBox="0 0 300 46" preserveAspectRatio="none" role="img" aria-label="채보 흐름 그래프">${bars}</svg></div>`;
}

// 이 곡 이 난이도의 점수 변화 (최근 20판)
function trendHtml(songId, diff) {
  const h = loadHistory().filter(x => x.s === songId && x.d === diff).slice(-20);
  if (h.length < 2) return '';
  const lo = Math.min(...h.map(x => x.sc)), hi = Math.max(...h.map(x => x.sc));
  const span = Math.max(20000, hi - lo);
  const base = Math.max(0, hi - span);
  const pts = h.map((x, i) => [Math.round((i / (h.length - 1)) * 290) + 5, Math.round(38 - ((x.sc - base) / span) * 32)]);
  const line = pts.map(p => p.join(',')).join(' ');
  const dots = pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="2.5" fill="${h[i].ap ? '#ffd84a' : h[i].fc ? '#7fffd4' : h[i].r === 'F' ? '#ff6b6b' : '#fff'}"/>`).join('');
  const first = h[0].sc, last = h[h.length - 1].sc, diffSc = last - first;
  return `<div class="flow"><div class="flow-head"><small>점수 변화 (최근 ${h.length}판)</small><small class="muted">처음보다 ${diffSc >= 0 ? '+' : ''}${diffSc.toLocaleString()}</small></div>
    <svg class="trend-g" viewBox="0 0 300 44" role="img" aria-label="점수 변화 그래프"><polyline points="${line}" fill="none" stroke="#ff9ad5" stroke-width="1.5" vector-effect="non-scaling-stroke"/>${dots}</svg></div>`;
}

// ---------- 게임 ----------
async function loadImage(blob) {
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  const img = new Image();
  await new Promise((res) => { img.onload = res; img.onerror = res; img.src = url; setTimeout(res, 3000); });
  return img.width ? img : null;
}

// 곡 끝을 자른 경우 그 뒤 노트는 빼고, 걸친 홀드는 짧게
function cutChart(chart, endAt) {
  if (!endAt) return chart;
  const notes = [];
  for (const n of chart.notes) {
    if (n.t > endAt - 0.3) continue;
    if (n.type === 'hold' && n.end > endAt) {
      if (endAt - n.t < 0.25) { const { end, ...rest } = n; notes.push({ ...rest, type: 'tap' }); continue; }
      notes.push({ ...n, end: endAt }); continue;
    }
    notes.push(n);
  }
  return { ...chart, notes };
}

async function startGame(opts = {}) {
  const song = S.songs.find(s => s.id === S.sel);
  if (!song) return;
  if (S.settings.landscape !== false && isTouchPhone()) enterFull(true);
  const chart = S.charts[DB.chartId(song.id, S.diff)];
  if (!chart || !chart.notes.length) { toast('이 난이도는 노트가 없어요. 채보를 다시 만들어 보세요.'); return; }
  previewStop(); previewToken++;
  await resumeCtx();
  busy('불러오는 중', 0.3);
  let buffer;
  try { buffer = await loadSongBuffer(song); } catch (e) { busy(null); toast('음악을 불러오지 못했어요.'); return; }
  if (song.gain == null) { song.gain = loudnessGain(buffer); DB.put('songs', song); }
  const bgImage = await loadImage(S.settings.bgStyle === 'stars' ? (song.bg || song.jacket) : song.bg);
  const friends = S.settings.bgStyle === 'stars' ? [] : await friendImages(song);
  if (!S.friendImgs) await friendImages(null);
  const plist = PT.loadPartners();
  const team = opts.practice ? [] : PT.loadTeam(plist).map(id => plist.find(p => p.id === id)).filter(Boolean)
    .map(p => ({ id: p.id, name: p.name, skill: p.skill, level: p.level, value: PT.skillValue(p), img: S.friendImgs?.[p.id] || null }));
  await loadPartner();
  busy(null);
  show('scr-game');
  $('#pause-menu').classList.add('hidden');
  const settings = { ...S.settings, offset: (S.settings.offset || 0) + (song.offset || 0) };
  if (opts.challenge) {
    const m = opts.challenge.mod.set;
    Object.assign(settings, { mirror: false, laneRandom: false, laneCover: 0 }, m);
    if (m.speedAdd) settings.speed = Math.min(12, (settings.speed || 7) + m.speedAdd);
  }
  let playChart = cutChart(chart, song.endAt);
  if (opts.practice?.end) playChart = cutChart(playChart, opts.practice.end + 0.3);
  if (S.game) S.game.destroy();
  const canvas = $('#game-canvas');
  const run = () => {
    S.game = new Game(canvas, {
      song, chart: playChart, buffer, settings, bgImage, friends, team, partner: S.partnerImg || team[0]?.img || null, diff: S.diff, startCombo: opts.medley?.combo || 0, medleyInfo: opts.medley ? { i: opts.medley.idx + 1, n: opts.medley.ids.length } : null, auto: opts.auto, practice: opts.practice,
      pace: opts.auto || opts.practice ? null : S.scores[DB.chartId(song.id, S.diff)]?.pace,
      onPauseChange: (p) => $('#pause-menu').classList.toggle('hidden', !p),
      onEnd: (res) => onGameEnd(song, chart, res, opts),
      onLoop: (res) => {
        const c = res.counts;
        toast(`${opts.practice.n}번째: PERFECT ${c.perfect} · GREAT ${c.great} · GOOD ${c.good} · BAD ${c.bad} · MISS ${c.miss}`);
        opts.practice.n++;
        if (S.game) { S.game.destroy(); S.game = null; }
        run();
      },
    });
    S.lastRun = run;
    S.game.start();
  };
  run();
}

$('#btn-pause').onclick = () => S.game && S.game.pause();
$('#btn-resume').onclick = () => S.game && S.game.resume();
$('#btn-retry').onclick = () => { if (S.game) { S.game.destroy(); S.game = null; } $('#pause-menu').classList.add('hidden'); S.lastRun && S.lastRun(); };
$('#btn-quit').onclick = () => { if (S.game) { S.game.destroy(); S.game = null; } backToSelect(); };

function backToSelect() {
  show('scr-select');
  renderList(); renderDetail();
  if (S.sel) selectSong(S.sel);
}

// ---------- 플레이 기록 (최근 500판) ----------
const HIST_KEY = 'pokerhythm-history';
function loadHistory() {
  try { const h = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); return Array.isArray(h) ? h : []; } catch (e) { return []; }
}
function saveHistory(h) {
  try { localStorage.setItem(HIST_KEY, JSON.stringify(h.slice(-500))); } catch (e) {}
}
function addHistory(song, res) {
  const h = loadHistory();
  h.push({ s: song.id, n: song.title, d: S.diff, sc: res.score, r: res.failed ? 'F' : rankOf(res.score), fc: !!res.fc, ap: !!res.ap, mc: res.maxCombo, sec: Math.round(res.playedSec || 0), t: Date.now() });
  saveHistory(h);
}

async function onGameEnd(song, chart, res, opts) {
  if (S.game) { S.game.destroy(); S.game = null; }
  const id = DB.chartId(song.id, S.diff);
  const prev = S.scores[id];
  let isNew = false;
  if (!res.auto && !res.practice) {
    song.plays = (song.plays || 0) + 1;
    await DB.put('songs', song);
    const rec = prev ? { ...prev } : { id, songId: song.id, diff: S.diff, score: 0, maxCombo: 0, fc: false, ap: false, plays: 0 };
    rec.plays = (rec.plays || 0) + 1;
    if (!res.failed) {
      if (res.score > rec.score) { rec.score = res.score; isNew = !!prev || true; rec.date = Date.now(); if (res.pace) rec.pace = res.pace; }
      rec.maxCombo = Math.max(rec.maxCombo || 0, res.maxCombo);
      rec.fc = rec.fc || res.fc; rec.ap = rec.ap || res.ap;
    }
    await DB.put('scores', rec);
    S.scores[id] = rec;
    if (prev && res.score <= prev.score) isNew = false;
    res.partnerGains = growTeam(res);
    {
      const w = PT.loadWallet();
      const di = Math.max(0, DIFFS.findIndex(d => d.key === S.diff));
      const rw0 = PT.clearReward(res, 0, 'D', false);
      const first = rw0.total > 0 && !w.firstClears[id];
      const rw = PT.clearReward(res, di, res.failed ? 'F' : rankOf(res.score), first);
      if (first) w.firstClears[id] = 1;
      w.gems += rw.total; w.earned = (w.earned || 0) + rw.total;
      try { PT.saveWallet(w); } catch (e) {}
      res.gemReward = rw;
      updateGemChip();
    }
    const before = earnedBadges({ h: loadHistory(), songs: S.songs, daily: loadDaily() });
    addHistory(song, res);
    const after = earnedBadges({ h: loadHistory(), songs: S.songs, daily: loadDaily() });
    res.newBadges = BADGES.filter(b => after.has(b.id) && !before.has(b.id));
  }
  if (opts.medley) {
    const m = opts.medley;
    m.results.push({ id: song.id, title: song.title, level: chart?.level, res, isNew });
    m.combo = res.endCombo || 0;
    (res.newBadges || []).forEach(b => m.badges.push(b));
    m.idx++;
    if (!res.failed && m.idx < m.ids.length) { S.sel = m.ids[m.idx]; startGame({ medley: m }); return; }
    showMedleyResult(m);
    return;
  }
  if (opts.challenge && !res.auto && !res.practice) {
    const r = recordDaily(opts.challenge, res);
    res.daily = { ...r, mod: opts.challenge.mod.name };
    if (r.newlyCleared) {
      const tot = loadDaily().clearedTotal || 0;
      const extra = BADGES.filter(b => (b.id === 'daily1' && tot === 1) || (b.id === 'daily7' && tot === 7));
      if (extra.length) res.newBadges = [...(res.newBadges || []), ...extra];
    }
  }
  showResult(song, res, isNew, opts);
}

// 파트너 성장: 팀 모두 경험치와 친밀도를 받아요 (리더는 조금 더)
function growTeam(res) {
  const list = PT.loadPartners();
  const team = PT.loadTeam(list);
  if (!team.length) return [];
  const di = Math.max(0, DIFFS.findIndex(d => d.key === S.diff));
  const rw = PT.playReward(res, di, res.failed ? 'F' : rankOf(res.score));
  const out = [];
  team.forEach((id, i) => {
    const p = list.find(x => x.id === id);
    if (!p) return;
    const lv0 = p.level;
    const gain = Math.round(rw.exp * (i === 0 ? 1.2 : 1));
    PT.addExp(p, gain);
    p.bond = Math.min(100, (p.bond || 0) + rw.bond + (i === 0 && rw.bond > 0 ? 1 : 0));
    p.plays = (p.plays || 0) + 1;
    out.push({ id, name: p.name, url: p.url, lv0, lv: p.level, gain, exp: p.exp, need: PT.expToNext(p.level), bond: p.bond, leader: i === 0, max: p.level >= PT.MAX_LV });
  });
  try { PT.savePartners(list); } catch (e) {}
  return out;
}
function partnerGainsHtml(g) {
  if (!g?.length) return '';
  return `<div class="pt-gains"><small>파트너 경험치</small>${g.map(x => `<div class="pt-gain">
    <img src="${x.url}" alt=""><div class="pg-main"><div class="pg-top"><b>${escapeHtml(x.name)}</b>${x.leader ? '<span class="pg-tag">리더</span>' : ''}<span class="pg-lv">Lv ${x.lv}${x.lv > x.lv0 ? ` <em>레벨 업!</em>` : ''}</span><span class="pg-exp">+${x.gain} EXP</span></div>
    <div class="pg-bar"><i style="width:${x.max ? 100 : Math.round(x.exp / x.need * 100)}%"></i></div><div class="pg-bond">친밀도 ${x.bond} / 100</div></div></div>`).join('')}</div>`;
}

// ---------- 파트너 창: 등록, 팀 편성, 자세히 보기 ----------
function partnersDialog(selId) {
  const list = PT.loadPartners();
  const team = PT.loadTeam(list);
  const byId = (id) => list.find(x => x.id === id);
  const sel = selId ? byId(selId) : null;
  const slots = Array.from({ length: PT.TEAM_SIZE }, (_, i) => {
    const m = byId(team[i]);
    return m ? `<button class="pt-slot" data-pid="${m.id}"><img src="${m.url}" alt=""><span>${escapeHtml(m.name)}</span><small>${i === 0 ? '리더' : (i + 1) + '번'} · Lv ${m.level}</small></button>`
      : `<div class="pt-slot empty"><span>비어 있음</span></div>`;
  }).join('');
  const card = (m) => {
    const ti = team.indexOf(m.id);
    return `<button class="pt-card${ti >= 0 ? ' in' : ''}${m.id === selId ? ' sel' : ''}${m.owned ? '' : ' locked'}" data-pid="${m.id}"><img src="${m.url}" alt=""><span class="pt-name">${escapeHtml(m.name)}</span><span class="pt-star s${m.star}">${'★'.repeat(m.star)}</span><span class="pt-lv">${m.owned ? 'Lv ' + m.level : '뽑기 후보'}</span>${ti >= 0 ? `<span class="pt-team">${ti === 0 ? '리더' : '팀'}</span>` : ''}</button>`;
  };
  let detail = '<p class="muted small">파트너를 누르면 자세히 볼 수 있어요.</p>';
  if (sel) {
    const ti = team.indexOf(sel.id);
    const need = PT.expToNext(sel.level);
    detail = `<div class="pt-d-head"><img src="${sel.url}" alt=""><div class="pt-d-info">
        <label class="field"><span>이름</span><input id="pt-name" type="text" maxlength="16" value="${escapeHtml(sel.name)}"></label>
        <div class="pt-d-lv">Lv <b>${sel.level}</b>${sel.level >= PT.MAX_LV ? ' (최고)' : ` · 다음 레벨까지 ${need - sel.exp} EXP`}</div>
        <div class="pg-bar"><i style="width:${sel.level >= PT.MAX_LV ? 100 : Math.round(sel.exp / need * 100)}%"></i></div>
        <div class="pt-d-bond">친밀도 ${sel.bond} / 100 <span class="pt-hearts">${'♥'.repeat(Math.round(sel.bond / 20))}${'♡'.repeat(5 - Math.round(sel.bond / 20))}</span> · 함께한 곡 ${sel.plays || 0}번</div>
      </div></div>
      <div class="row"><label for="pt-star">희귀도 (뽑기에서 나오는 확률)</label><select id="pt-star">${[1, 2, 3].map(st => `<option value="${st}"${sel.star === st ? ' selected' : ''}>${'★'.repeat(st)} (${Math.round(PT.RATES[st] * 100)}%)</option>`).join('')}</select></div>
      <div class="row"><label for="pt-skill">스킬</label><select id="pt-skill">${Object.entries(PT.SKILLS).map(([k, v]) => `<option value="${k}"${sel.skill === k ? ' selected' : ''}>${v.icon} ${v.name}</option>`).join('')}</select></div>
      <p class="pt-skilltext">${escapeHtml(PT.skillText(sel))} <span class="muted small">(레벨과 친밀도가 오를수록 세져요)</span></p>
      ${sel.owned ? '' : '<p class="pt-locked-note">아직 뽑지 않은 파트너예요. 뽑기에서 나오면 팀에 넣을 수 있어요.</p>'}
      <div class="sub-row">
        ${!sel.owned ? '' : ti >= 0 ? '<button class="btn sm" id="pt-out">팀에서 빼기</button>' : `<button class="btn sm primary" id="pt-in"${team.length >= PT.TEAM_SIZE ? ' disabled' : ''}>팀에 넣기</button>`}
        ${ti > 0 ? '<button class="btn sm" id="pt-lead">리더로 정하기</button>' : ''}
        ${PT.isBuiltin(sel) ? '' : '<button class="btn sm ghost danger" id="pt-del">지우기</button>'}
      </div>
      ${sel.owned && ti < 0 && team.length >= PT.TEAM_SIZE ? '<p class="muted small">팀이 꽉 찼어요. 한 마리를 빼면 넣을 수 있어요.</p>' : ''}`;
  }
  openModal(`<h3>파트너</h3>
    <p class="muted small">도트 포켓몬 사진과 이름으로 파트너를 뽑기 후보에 등록하고, 희귀도(별 1~3)를 정해요. 뽑기에서 나온 파트너만 가질 수 있어요. 팀(최대 5마리)은 곡을 할 때마다 경험치와 친밀도를 받아 레벨이 오르고, 곡 중간에 순서대로 스킬을 써요. 맨 앞이 리더이고 경험치를 조금 더 받아요. 영상용 도트 파트너는 처음부터 들어 있어요(준귤은 처음부터 함께해요).</p>
    <h4>팀</h4><div class="team-row">${slots}</div>
    <h4>파트너 <span class="muted small">가진 파트너 ${list.filter(x => x.owned).length} / ${list.length} · 직접 등록 ${PT.userCount(list)} / ${PT.MAX_PARTNERS}</span> <button class="btn sm primary" id="pt-go-gacha">뽑기</button></h4>
    <div class="pt-grid">${list.map(card).join('') || '<p class="muted small">아직 파트너가 없어요. 사진으로 등록해 보세요.</p>'}</div>
    <div class="pt-drop" id="pt-drop">도트 사진 여러 장을 여기로 끌어다 놓거나 아래 버튼으로 한꺼번에 골라요. 파일 이름이 파트너 이름이 되고(나중에 바꿀 수 있어요), 흰색이나 단색 배경과 빈 여백은 자동으로 지워요.</div>
    <div class="sub-row"><label for="pt-newstar" class="muted small">새로 등록할 별</label><select id="pt-newstar">${[1, 2, 3].map(st => `<option value="${st}"${(S.newStar || 1) === st ? ' selected' : ''}>${'★'.repeat(st)}</option>`).join('')}</select><label class="btn sm" for="pt-file">사진으로 후보 등록</label><input type="file" id="pt-file" accept="image/*" multiple hidden><button class="btn sm" id="pt-blob">사진 없이 후보 등록 (기본 도트 모양)</button></div>
    <div id="pt-detail" class="pt-detail">${detail}</div>
    <div class="modal-actions"><button class="btn primary" data-a="x">닫기</button></div>`, (p) => {
    p.querySelector('[data-a=x]').onclick = closeModal;
    p.querySelector('#pt-go-gacha').onclick = () => gachaDialog();
    p.querySelector('#pt-newstar').onchange = (e) => { S.newStar = +e.target.value; };
    const drop = p.querySelector('#pt-drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation(); drop.classList.remove('over');
      const before = PT.loadPartners().length;
      const n = await addFriendFiles(e.dataTransfer?.files || [], S.newStar || 1);
      const after = PT.loadPartners();
      if (n) { toast(`뽑기 후보 ${n}마리를 등록했어요`); partnersDialog(after[after.length - 1]?.id); }
      else toast('그림 파일만 등록할 수 있어요');
    });
    p.querySelectorAll('[data-pid]').forEach(b => b.onclick = () => partnersDialog(b.dataset.pid));
    const fin = p.querySelector('#pt-file');
    fin.onchange = async () => {
      const before = PT.loadPartners().length;
      const n = await addFriendFiles(fin.files || [], S.newStar || 1);
      fin.value = '';
      const after = PT.loadPartners();
      if (n) { toast(`뽑기 후보 ${n}마리를 등록했어요`); autoJoin(after.slice(before).map(x => x.id)); partnersDialog(after[after.length - 1]?.id); }
    };
    p.querySelector('#pt-blob').onclick = () => {
      const l = PT.loadPartners();
      if (PT.userCount(l) >= PT.MAX_PARTNERS) { toast(`직접 등록하는 파트너는 ${PT.MAX_PARTNERS}마리까지예요`); return; }
      const id = newPartnerId();
      l.push({ id, url: PT.makeBlob(id), name: `친구 ${l.length + 1}`, star: S.newStar || 1, owned: false });
      saveFriendList(l); autoJoin([id]);
      partnersDialog(id);
    };
    if (!sel) return;
    const nameEl = p.querySelector('#pt-name');
    nameEl.onchange = () => { const l = PT.loadPartners(); const m = l.find(x => x.id === sel.id); if (m) { m.name = nameEl.value.trim().slice(0, 16) || m.name; saveFriendList(l); partnersDialog(sel.id); } };
    p.querySelector('#pt-star').onchange = (e) => { const l = PT.loadPartners(); const m = l.find(x => x.id === sel.id); if (m) { m.star = +e.target.value; saveFriendList(l); partnersDialog(sel.id); } };
    p.querySelector('#pt-skill').onchange = (e) => { const l = PT.loadPartners(); const m = l.find(x => x.id === sel.id); if (m) { m.skill = e.target.value; saveFriendList(l); partnersDialog(sel.id); } };
    const tm = () => PT.loadTeam();
    p.querySelector('#pt-in')?.addEventListener('click', () => { const t = tm(); if (t.length < PT.TEAM_SIZE) { t.push(sel.id); PT.saveTeam(t); } partnersDialog(sel.id); });
    p.querySelector('#pt-out')?.addEventListener('click', () => { PT.saveTeam(tm().filter(x => x !== sel.id)); partnersDialog(sel.id); });
    p.querySelector('#pt-lead')?.addEventListener('click', () => { PT.saveTeam([sel.id, ...tm().filter(x => x !== sel.id)]); partnersDialog(sel.id); });
    const del = p.querySelector('#pt-del');
    if (del) del.onclick = () => {
      if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = '한 번 더 누르면 지워져요'; return; }
      saveFriendList(PT.loadPartners().filter(x => x.id !== sel.id));
      PT.saveTeam(tm().filter(x => x !== sel.id));
      partnersDialog();
    };
  });
}
// ---------- 뽑기 ----------
function updateGemChip() {
  const el = document.getElementById('gem-chip');
  if (el) el.textContent = PT.loadWallet().gems.toLocaleString();
}
function gachaDialog() {
  const list = PT.loadPartners();
  const w = PT.loadWallet();
  const rates = PT.poolRates(list);
  const pct = (x) => (x * 100).toFixed(x * 100 < 1 ? 2 : 1) + '%';
  const rateRows = [3, 2, 1].filter(st => rates[st]).map(st => `<div class="ga-rate"><span class="pt-star s${st}">${'★'.repeat(st)}</span><b>${pct(rates[st].rate)}</b><span class="muted small">${rates[st].members.map(m => `${escapeHtml(m.name)} ${pct(rates[st].each)}`).join(' · ')}</span></div>`).join('');
  const left = rates[3] ? Math.max(1, PT.PITY_STAR3 - w.pity) : null;
  openModal(`<h3>파트너 뽑기</h3>
    <div class="ga-top"><span class="gem-ico"></span><b>${w.gems.toLocaleString()}</b><span class="muted small">곡을 클리어할 때마다 보석을 받아요</span></div>
    ${list.length ? `<div class="ga-rates"><small>나올 확률 (등록한 뽑기 후보 기준)</small>${rateRows}</div>
    <p class="muted small">10회 뽑기에는 별 2개 이상이 꼭 하나 들어 있어요.${left ? ` 별 3개는 ${PT.PITY_STAR3}번 안에 꼭 나와요 (앞으로 ${left}번).` : ''} 이미 가진 파트너가 또 나오면 그 파트너가 경험치(별 × 100)와 친밀도 5를 받아요.</p>
    <div class="ga-btns"><button class="btn big" id="ga-1"${w.gems < PT.COST_ONE ? ' disabled' : ''}>1회 뽑기<small>보석 ${PT.COST_ONE}</small></button><button class="btn big primary" id="ga-10"${w.gems < PT.COST_TEN ? ' disabled' : ''}>10회 뽑기<small>보석 ${PT.COST_TEN}</small></button></div>`
    : '<p>아직 뽑기 후보가 없어요. 파트너 창에서 도트 포켓몬 사진을 후보로 등록해 주세요.</p>'}
    <div class="modal-actions"><button class="btn" id="ga-pt">파트너 창</button><button class="btn primary" data-a="x">닫기</button></div>`, (p) => {
    p.querySelector('[data-a=x]').onclick = closeModal;
    p.querySelector('#ga-pt').onclick = () => partnersDialog();
    const go = (n) => {
      const cost = n === 10 ? PT.COST_TEN : PT.COST_ONE;
      const l = PT.loadPartners(), wl = PT.loadWallet();
      if (wl.gems < cost) { toast('보석이 모자라요. 곡을 클리어하면 받을 수 있어요'); return; }
      wl.gems -= cost;
      const res = PT.pull(n, l, wl);
      if (!res.length) return;
      try { PT.saveWallet(wl); saveFriendList(l); } catch (e) { toast('저장하지 못했어요'); return; }
      autoJoin(res.filter(r => r.isNew).map(r => r.id));
      updateGemChip();
      gachaReveal(res);
    };
    p.querySelector('#ga-1')?.addEventListener('click', () => go(1));
    p.querySelector('#ga-10')?.addEventListener('click', () => go(10));
  });
}
// 뽑기 연출: 카드가 하나씩 뒤집혀요 (별 3개는 무지개빛)
function gachaReveal(res) {
  const best = Math.max(...res.map(r => r.star));
  openModal(`<h3>뽑기 결과</h3>
    <div class="ga-cards ${res.length > 1 ? 'ten' : 'one'} best${best}">${res.map((r, i) => `<div class="ga-card s${r.star}" style="--d:${0.15 + i * 0.22}s">
      <div class="ga-back"></div>
      <div class="ga-front"><img src="${r.url}" alt=""><span class="pt-star s${r.star}">${'★'.repeat(r.star)}</span><b>${escapeHtml(r.name)}</b>
      ${r.isNew ? '<em class="ga-new">NEW</em>' : `<small>겹침: 경험치 +${r.dup.exp}${r.dup.lvUp ? ` · 레벨 업!` : ''}</small>`}</div></div>`).join('')}</div>
    <div class="modal-actions"><button class="btn" id="gr-again">다시 뽑으러</button><button class="btn" id="gr-pt">파트너 창</button><button class="btn primary" data-a="x">닫기</button></div>`, (p) => {
    p.querySelector('[data-a=x]').onclick = closeModal;
    p.querySelector('#gr-again').onclick = () => gachaDialog();
    p.querySelector('#gr-pt').onclick = () => partnersDialog();
    // 카드를 누르면 바로 다 보여요
    p.querySelector('.ga-cards').onclick = (e) => e.currentTarget.classList.add('skip');
  });
}

// 새로 등록한 파트너는 팀에 빈자리가 있으면 바로 넣어요
function autoJoin(ids) {
  const t = PT.loadTeam();
  const owned = new Set(PT.loadPartners().filter(p => p.owned).map(p => p.id));
  for (const id of ids) if (owned.has(id)) if (t.length < PT.TEAM_SIZE && !t.includes(id)) t.push(id);
  PT.saveTeam(t);
}

// 타이밍 분포 그림 (빨리 친 쪽이 왼쪽)
function timingChart(res) {
  const errs = res.errs || [];
  if (errs.length < 5 || res.auto) return '';
  const w = res.win || { perfect: 0.042, great: 0.083, good: 0.108, bad: 0.125 };
  const lim = Math.round(w.bad * 1000), bw = 5;
  const nb = Math.ceil(lim * 2 / bw);
  const bins = new Array(nb).fill(0);
  for (const e of errs) bins[Math.max(0, Math.min(nb - 1, Math.floor((e + lim) / bw)))]++;
  const mx = Math.max(...bins, 1);
  const W = 300, H = 64, x = (ms) => (ms + lim) / (lim * 2) * W;
  const zone = (a, b, c) => `<rect x="${x(-b)}" y="0" width="${x(-a) - x(-b)}" height="${H}" fill="${c}"/><rect x="${x(a)}" y="0" width="${x(b) - x(a)}" height="${H}" fill="${c}"/>`;
  const p = Math.round(w.perfect * 1000), g = Math.round(w.great * 1000), gd = Math.round(w.good * 1000);
  const bars = bins.map((v, i) => v ? `<rect x="${(i * W / nb).toFixed(1)}" y="${(H - v / mx * (H - 4)).toFixed(1)}" width="${(W / nb - 1).toFixed(1)}" height="${(v / mx * (H - 4)).toFixed(1)}" rx="1" fill="#fff" opacity="0.85"/>` : '').join('');
  return `<div class="timing"><div class="timing-head"><span>빨리</span><span>치는 타이밍</span><span>늦게</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="치는 타이밍 분포">
      <rect x="${x(-p)}" y="0" width="${x(p) - x(-p)}" height="${H}" fill="rgba(255,230,120,0.22)"/>
      ${zone(p, g, 'rgba(255,120,200,0.16)')}${zone(g, gd, 'rgba(110,190,255,0.13)')}${zone(gd, lim, 'rgba(160,160,255,0.08)')}
      <line x1="${W / 2}" y1="0" x2="${W / 2}" y2="${H}" stroke="rgba(255,255,255,0.5)" stroke-dasharray="2 3"/>
      ${bars}</svg>
    <div class="muted small">평균 ${res.meanErrMs > 0 ? '+' : ''}${res.meanErrMs}ms ${res.meanErrMs > 3 ? '(조금 늦게)' : res.meanErrMs < -3 ? '(조금 빨리)' : '(딱 맞게)'}</div></div>`;
}

function showResult(song, res, isNew, opts) {
  const d = DIFFS.find(x => x.key === S.diff);
  const chart = S.charts[DB.chartId(song.id, S.diff)];
  const rank = res.failed ? 'F' : rankOf(res.score);
  const c = res.counts;
  let hint = '';
  if (!res.auto && Math.abs(res.meanErrMs) >= 12 && (c.perfect + c.great + c.good) > 20) {
    const sug = S.settings.offset + res.meanErrMs;
    hint = `<p class="err-hint">평균적으로 ${Math.abs(res.meanErrMs)}ms ${res.meanErrMs > 0 ? '늦게' : '빨리'} 쳤어요. 오프셋을 ${sug}ms로 바꾸면 더 잘 맞을 수 있어요.
      <button class="btn sm" id="apply-off">${sug}ms로 바꾸기</button></p>`;
  }
  $('#result-body').innerHTML = `
    <div class="result-left">
      <div class="muted">${escapeHtml(song.title)} · <span style="color:${d.color}">${d.name} ${chart?.level ?? ''}</span>${res.auto ? ' · 자동 플레이' : ''}${res.practice ? ' · 연습' : ''}${judgeTag() ? ' · ' + judgeTag() : ''}</div>
      <div class="rank">${rank}</div>
      <div class="result-score">${res.score.toLocaleString()}</div>
      <div>${res.ap ? '<span class="badge ap">ALL PERFECT</span>' : res.fc ? '<span class="badge fc">FULL COMBO</span>' : ''}${isNew ? '<span class="badge new">최고 기록!</span>' : ''}${res.failed ? '<span class="badge fail">실패</span>' : ''}</div>
      ${res.daily ? `<div class="daily-res">오늘의 도전 (${res.daily.mod}) · ${res.daily.newlyCleared ? '<b>성공했어요!</b>' : res.daily.rec.cleared ? '오늘은 이미 성공했어요' : 'A 랭크 이상이면 성공이에요'} · 오늘 최고 ${res.daily.rec.best.toLocaleString()}</div>` : ''}
    </div>
    <div class="jtable">
      ${['perfect', 'great', 'good', 'bad', 'miss'].map(k => `<div class="jrow j-${k}"><span>${k.toUpperCase()}</span><span>${c[k]}</span></div>`).join('')}
      <div class="jrow"><span>최대 콤보</span><span>${res.maxCombo} / ${res.comboTotal || res.total}</span></div>
      <div class="jrow small"><span style="color:#7fd0ff">FAST ${res.fast}</span><span style="color:#ff9d7a">LATE ${res.late}</span></div>
      ${timingChart(res)}
      ${hint}
      ${res.gemReward ? `<div class="gem-res"><span class="gem-ico"></span><b>보석 +${res.gemReward.total}</b>${res.gemReward.parts.length ? `<small>${res.gemReward.parts.map(x => `${x[0]} ${x[1]}`).join(' · ')}</small>` : '<small>클리어하면 보석을 받아요</small>'}</div>` : ''}
      ${partnerGainsHtml(res.partnerGains)}
      ${res.newBadges?.length ? `<div class="new-badges"><small>새 배지를 받았어요!</small><div class="bdg-row">${res.newBadges.map(b => badgeHtml(b, true, true)).join('')}</div></div>` : ''}
    </div>
    <div class="result-actions">
      <button class="btn big primary" id="res-retry">다시 하기</button>
      <button class="btn big" id="res-back">곡 선택으로</button>
      ${res.auto ? '' : '<button class="btn big ghost" id="res-img">결과 사진 저장</button>'}
    </div>
    <p class="muted small result-keys">엔터: 다시 하기 · Esc: 곡 선택으로</p>`;
  show('scr-result');
  $('#res-retry').onclick = () => { show('scr-game'); $('#pause-menu').classList.add('hidden'); S.lastRun && S.lastRun(); };
  $('#res-back').onclick = () => backToSelect();
  const ri = $('#res-img');
  if (ri) ri.onclick = async () => {
    ri.disabled = true;
    try { await saveResultImage(song, res, rank, d, chart?.level); } catch (e) { toast('사진을 만들지 못했어요.'); }
    ri.disabled = false;
  };
  const ap = $('#apply-off');
  if (ap) ap.onclick = () => { S.settings.offset = S.settings.offset + res.meanErrMs; persist(); ap.outerHTML = '<b>바꿨어요</b>'; };
}

// 결과를 사진 한 장으로 (자랑용)
async function saveResultImage(song, res, rank, d, level) {
  const cv = document.createElement('canvas');
  const head = getComputedStyle(document.body).getPropertyValue('--head') || 'sans-serif';
  try { await document.fonts?.ready; } catch (e) {}
  const img = await loadImage(song.jacket);
  const tags = [res.practice ? '연습' : '', judgeTag(), S.settings.laneRandom ? '레인 섞기' : '', S.settings.mirror ? '미러' : ''].filter(Boolean).join(' · ');
  drawResult(cv, { song, res, rank, d, level, img, head, tags });
  const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
  if (!blob) throw new Error('no blob');
  const name = `포켓몬리듬_${song.title.replace(/[\\/:*?"<>|]/g, '').slice(0, 30)}_${d.name}.png`;
  const file = typeof File === 'function' ? new File([blob], name, { type: 'image/png' }) : null;
  if (file && navigator.canShare?.({ files: [file] }) && /Mobi|Android|iPhone|iPad/.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  if (await saveBlob(blob, name)) toast('결과 사진을 저장했어요.');
}
// 파일 저장: 안드로이드 앱 안에서는 앱이 다운로드 폴더에 저장하고, 브라우저에서는 내려받기로
async function saveBlob(blob, name) {
  const app = window.PokeRhythmApp;
  if (app && app.saveFile) {
    const b64 = await new Promise((r, j) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1] || ''); fr.onerror = j; fr.readAsDataURL(blob); });
    const ok = app.saveFile(name, blob.type || 'application/octet-stream', b64);
    if (!ok) toast('저장하지 못했어요');
    else toast(`다운로드 폴더에 ${name} 저장했어요`);
    return false;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return true;
}

// ---------- 메들리: 여러 곡을 이어서 ----------
function medleyDialog(cur) {
  const d = DIFFS.find(x => x.key === S.diff);
  const songs = sortedSongs().filter(s => S.charts[DB.chartId(s.id, S.diff)]?.notes?.length);
  const pre = new Set([cur.id, ...(S.medleyLast || [])]);
  openModal(`<h3>메들리</h3>
    <p class="muted small">고른 곡을 쉬지 않고 이어서 해요. 콤보도 다음 곡으로 이어져요. 난이도는 지금 고른 <b style="color:${d.color}">${d.name}</b>예요.</p>
    <div class="medley-list">${songs.map(s => `<label class="medley-item"><input type="checkbox" value="${escapeHtml(s.id)}" ${pre.has(s.id) ? 'checked' : ''}><span>${escapeHtml(s.title)}</span><small class="muted">Lv ${S.charts[DB.chartId(s.id, S.diff)]?.level ?? '-'}</small></label>`).join('')}</div>
    <div class="sub-row" style="margin-top:8px"><button class="btn sm ghost" id="md-rand">아무 곡이나 3곡</button><button class="btn sm ghost" id="md-none">모두 빼기</button><label class="row" style="border:0;padding:0;margin-left:auto"><span>순서 섞기</span><span class="switch"><input type="checkbox" id="md-shuf"><span></span></span></label></div>
    <p class="muted small" id="md-count"></p>
    <div class="modal-actions"><button class="btn" data-a="x">닫기</button><button class="btn primary" data-a="go">메들리 시작</button></div>`, (p) => {
    const boxes = [...p.querySelectorAll('.medley-item input')];
    const count = () => { const n = boxes.filter(b => b.checked).length; p.querySelector('#md-count').textContent = n < 2 ? '두 곡 이상 골라 주세요.' : `${n}곡을 이어서 해요.`; p.querySelector('[data-a=go]').disabled = n < 2; };
    boxes.forEach(b => b.onchange = count);
    p.querySelector('#md-none').onclick = () => { boxes.forEach(b => b.checked = false); count(); };
    p.querySelector('#md-rand').onclick = () => {
      boxes.forEach(b => b.checked = false);
      const pool = boxes.slice();
      for (let i = 0; i < 3 && pool.length; i++) pool.splice(Math.floor(Math.random() * pool.length), 1)[0].checked = true;
      count();
    };
    count();
    p.querySelector('[data-a=x]').onclick = closeModal;
    p.querySelector('[data-a=go]').onclick = () => {
      let ids = boxes.filter(b => b.checked).map(b => b.value);
      if (ids.length < 2) return;
      S.medleyLast = ids.slice();
      if (p.querySelector('#md-shuf').checked) for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
      closeModal();
      startMedley(ids);
    };
  });
}

function startMedley(ids) {
  const m = { ids: ids.slice(), idx: 0, combo: 0, results: [], badges: [], diff: S.diff };
  S.sel = ids[0];
  startGame({ medley: m });
}

function showMedleyResult(m) {
  const d = DIFFS.find(x => x.key === m.diff) || DIFFS[1];
  const rs = m.results;
  const failed = rs.some(r => r.res.failed);
  const total = rs.reduce((a, r) => a + r.res.score, 0);
  const avg = rs.length ? Math.round(total / rs.length) : 0;
  const counts = { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
  rs.forEach(r => Object.keys(counts).forEach(k => counts[k] += r.res.counts[k] || 0));
  const maxCombo = Math.max(0, ...rs.map(r => r.res.chainMax ?? r.res.maxCombo));
  const done = rs.length === m.ids.length && !failed;
  const fc = done && rs.every(r => r.res.fc), ap = done && rs.every(r => r.res.ap);
  const rank = failed ? 'F' : rankOf(avg);
  const uniq = [...new Map(m.badges.map(b => [b.id, b])).values()];
  $('#result-body').innerHTML = `
    <div class="result-left">
      <div class="muted">메들리 ${rs.length}${rs.length < m.ids.length ? ' / ' + m.ids.length : ''}곡 · <span style="color:${d.color}">${d.name}</span></div>
      <div class="rank">${rank}</div>
      <div class="result-score">${avg.toLocaleString()}</div>
      <div class="muted small">곡 점수 평균 · 합계 ${total.toLocaleString()}</div>
      <div>${ap ? '<span class="badge ap">ALL PERFECT</span>' : fc ? '<span class="badge fc">FULL COMBO</span>' : ''}${failed ? '<span class="badge fail">실패</span>' : ''}</div>
    </div>
    <div class="jtable">
      <div class="medley-res">${rs.map((r, i) => `<div class="mr-row"><span class="mr-n">${i + 1}</span><span class="mr-t">${escapeHtml(r.title)} <small class="muted">Lv ${r.level ?? '-'}</small></span><span class="hr-rank r-${r.res.failed ? 'F' : rankOf(r.res.score)}">${r.res.failed ? 'F' : rankOf(r.res.score)}</span><span class="mr-s">${r.res.score.toLocaleString()}${r.res.ap ? ' <span class="badge ap sm">AP</span>' : r.res.fc ? ' <span class="badge fc sm">FC</span>' : ''}${r.isNew ? ' <span class="badge new sm">최고</span>' : ''}</span></div>`).join('')}</div>
      ${['perfect', 'great', 'good', 'bad', 'miss'].map(k => `<div class="jrow j-${k}"><span>${k.toUpperCase()}</span><span>${counts[k]}</span></div>`).join('')}
      <div class="jrow"><span>최대 콤보 (곡을 넘어 이어진 콤보 포함)</span><span>${maxCombo}</span></div>
      ${uniq.length ? `<div class="new-badges"><small>새 배지를 받았어요!</small><div class="bdg-row">${uniq.map(b => badgeHtml(b, true, true)).join('')}</div></div>` : ''}
    </div>
    <div class="result-actions">
      <button class="btn big primary" id="res-retry">메들리 다시 하기</button>
      <button class="btn big" id="res-back">곡 선택으로</button>
    </div>
    <p class="muted small result-keys">엔터: 다시 하기 · Esc: 곡 선택으로</p>`;
  show('scr-result');
  $('#res-retry').onclick = () => { S.diff = m.diff; startMedley(m.ids); };
  $('#res-back').onclick = () => backToSelect();
}

// ---------- 연습 ----------
function practiceDialog(song) {
  const dur = Math.floor(song.endAt || song.duration || 60);
  const mem = S.practiceMem?.[song.id] || { start: 0, end: dur, rate: 1, loop: false };
  const end0 = Math.min(dur, Math.max(mem.end || dur, (mem.start || 0) + 5));
  openModal(`<h3>연습 모드</h3>
    <p class="muted small">원하는 구간을, 원하는 빠르기로 연습해요. 연습 기록은 최고 점수에 들어가지 않아요.</p>
    <div class="row"><label for="pr-start">시작 위치</label><input id="pr-start" type="range" min="0" max="${Math.max(0, dur - 5)}" step="1" value="${mem.start || 0}"><span class="val" id="pr-start-v">${formatTime(mem.start || 0)}</span></div>
    <div class="row"><label for="pr-end">끝 위치</label><input id="pr-end" type="range" min="5" max="${dur}" step="1" value="${end0}"><span class="val" id="pr-end-v">${end0 >= dur ? '끝까지' : formatTime(end0)}</span></div>
    <div class="row"><label for="pr-rate">빠르기</label><input id="pr-rate" type="range" min="0.5" max="1.5" step="0.05" value="${mem.rate || 1}"><span class="val" id="pr-rate-v">${(mem.rate || 1).toFixed(2)}배</span></div>
    <div class="row"><span>구간 반복 (끝나면 시작 위치로 돌아가요)</span><span class="switch"><input type="checkbox" id="pr-loop" ${mem.loop ? 'checked' : ''}><span></span></span></div>
    <div class="modal-actions"><button class="btn" data-a="x">닫기</button><button class="btn primary" data-a="go">연습 시작</button></div>`, (p) => {
    const st = p.querySelector('#pr-start'), en = p.querySelector('#pr-end'), rt = p.querySelector('#pr-rate'), lp = p.querySelector('#pr-loop');
    const fix = (moved) => {
      if (+en.value < +st.value + 5) { if (moved === 'st') en.value = Math.min(dur, +st.value + 5); else st.value = Math.max(0, +en.value - 5); }
      p.querySelector('#pr-start-v').textContent = formatTime(+st.value);
      p.querySelector('#pr-end-v').textContent = +en.value >= dur ? '끝까지' : formatTime(+en.value);
    };
    st.oninput = () => fix('st'); en.oninput = () => fix('en');
    rt.oninput = () => p.querySelector('#pr-rate-v').textContent = (+rt.value).toFixed(2) + '배';
    p.querySelector('[data-a=x]').onclick = closeModal;
    p.querySelector('[data-a=go]').onclick = () => {
      const pr = { start: +st.value, rate: +rt.value, end: +en.value >= dur ? null : +en.value, loop: lp.checked, n: 1 };
      S.practiceMem = S.practiceMem || {};
      S.practiceMem[song.id] = { start: pr.start, end: +en.value, rate: pr.rate, loop: pr.loop };
      closeModal(); startGame({ practice: pr });
    };
  });
}

// ---------- 곡 정보 / 사진 ----------
function songInfoDialog(song) {
  const jUrl = blobUrl('j:' + song.id, song.jacket), bUrl = song.bg ? blobUrl('b:' + song.id, song.bg) : null;
  openModal(`<h3>곡 정보 · 사진</h3>
    <label class="field"><span>제목</span><input id="si-title" type="text" value="${escapeHtml(song.title)}"></label>
    <label class="field"><span>아티스트</span><input id="si-artist" type="text" value="${escapeHtml(song.artist || '')}"></label>
    <label class="field"><span>묶음 (예: 1세대, 배틀 음악)</span><input id="si-group" type="text" list="si-groups" value="${escapeHtml(song.group || '')}" placeholder="비워 두면 묶음 없음"><datalist id="si-groups">${allGroups().map(g => `<option value="${escapeHtml(g)}">`).join('')}</datalist></label>
    <h4>사진 (직접 고른 사진을 넣어요)</h4>
    <div class="img-slots">
      <div class="img-slot ${jUrl ? 'has' : ''}" id="si-jacket" style="${jUrl ? `background-image:url('${jUrl}')` : ''}" tabindex="0" role="button">자켓 사진<br>(정사각형)</div>
      <div class="img-slot wide ${bUrl ? 'has' : ''}" id="si-bg" style="${bUrl ? `background-image:url('${bUrl}')` : ''}" tabindex="0" role="button">게임 배경 사진<br>(가로)</div>
    </div>
    <div class="sub-row" style="margin-top:8px"><button class="btn sm ghost" id="si-jx">자켓 지우기</button><button class="btn sm ghost" id="si-bx">배경 지우기</button></div>
    <input type="file" id="si-file" accept="image/*" hidden>
    <h4>도트 배경</h4>
    <div class="row"><label for="si-scene">풍경</label><select id="si-scene"><option value="">설정 따르기</option>${Object.entries(SCENE_NAMES).filter(([k]) => k !== 'auto').map(([k, v]) => `<option value="${k}"${song.scene === k ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
    <p class="muted small">이 곡에서 배경에 나올 친구 (아무것도 안 바꾸면 모두 나와요)</p>
    <div id="si-friends">${friendGridHtml(id => !Array.isArray(song.friends) || song.friends.includes(id))}</div>
    <h4>박자</h4>
    <div class="row"><label for="si-off">이 곡만 오프셋</label><input id="si-off" type="range" min="-200" max="200" step="1" value="${song.offset || 0}"><span class="val" id="si-off-v">${song.offset || 0}ms</span></div>
    <div class="row"><label for="si-bpm">BPM (분석값 ${song.bpm})</label><input id="si-bpm" type="number" min="40" max="300" step="0.01" value="${song.bpm}" style="width:110px"></div>
    <div class="row"><label for="si-end">곡 끝 자르기</label><input id="si-end" type="range" min="15" max="${Math.ceil(song.duration || 60)}" step="1" value="${Math.round(song.endAt || song.duration || 60)}"><span class="val" id="si-end-v">${song.endAt ? formatTime(song.endAt) : '끝까지'}</span></div>
    <div class="row"><label for="si-pv">미리듣기 시작</label><input id="si-pv" type="range" min="0" max="${Math.max(0, Math.floor((song.duration || 60) - 5))}" step="1" value="${Math.round(song.previewStart ?? (song.duration || 60) * 0.35)}"><span class="val" id="si-pv-v">${formatTime(song.previewStart ?? (song.duration || 60) * 0.35)}</span></div>
    <p class="muted small">게임 음악처럼 같은 부분이 계속 반복되는 곡은 끝을 잘라서 원하는 길이만 할 수 있어요.</p>
    <p class="muted small">BPM이 틀리게 잡혔으면 맞는 값을 넣고 ‘채보 다시 만들기’를 눌러 주세요. 직접 편집한 채보는 그대로 둬요.</p>
    <div class="sub-row"><button class="btn sm" id="si-regen">채보 다시 만들기</button>${song.demo ? '' : '<button class="btn sm danger" id="si-del">곡 지우기</button>'}</div>
    <div class="modal-actions"><button class="btn" data-a="x">닫기</button><button class="btn primary" data-a="save">저장</button></div>`, (p) => {
    let target = null;
    const fileIn = p.querySelector('#si-file');
    const pick = (t) => { target = t; fileIn.value = ''; fileIn.click(); };
    p.querySelector('#si-jacket').onclick = () => pick('jacket');
    p.querySelector('#si-bg').onclick = () => pick('bg');
    p.querySelectorAll('.img-slot').forEach(el => el.onkeydown = (e) => { if (e.key === 'Enter') el.click(); });
    fileIn.onchange = async () => {
      const f = fileIn.files[0];
      if (!f) return;
      const blob = await resizeImage(f, target === 'jacket' ? 512 : 1920, target === 'jacket').catch(() => null);
      if (!blob) { toast('사진을 읽지 못했어요'); return; }
      song[target] = blob;
      await DB.put('songs', song);
      const url = blobUrl((target === 'jacket' ? 'j:' : 'b:') + song.id, blob);
      const el = p.querySelector(target === 'jacket' ? '#si-jacket' : '#si-bg');
      el.style.backgroundImage = `url('${url}')`; el.classList.add('has');
      renderList(); renderDetail();
    };
    p.querySelector('#si-jx').onclick = async () => { delete song.jacket; await DB.put('songs', song); const el = p.querySelector('#si-jacket'); el.style.backgroundImage = ''; el.classList.remove('has'); renderList(); renderDetail(); };
    p.querySelector('#si-bx').onclick = async () => { delete song.bg; await DB.put('songs', song); const el = p.querySelector('#si-bg'); el.style.backgroundImage = ''; el.classList.remove('has'); };
    const off = p.querySelector('#si-off');
    off.oninput = () => p.querySelector('#si-off-v').textContent = off.value + 'ms';
    const endEl = p.querySelector('#si-end'), pvEl = p.querySelector('#si-pv');
    const endVal = () => (+endEl.value >= Math.floor(song.duration || 0) - 1 ? null : +endEl.value);
    endEl.oninput = () => p.querySelector('#si-end-v').textContent = endVal() ? formatTime(endVal()) : '끝까지';
    pvEl.oninput = () => p.querySelector('#si-pv-v').textContent = formatTime(+pvEl.value);
    pvEl.onchange = async () => {
      if (!S.settings.preview) return;
      try { const buf = await loadSongBuffer(song); previewPlay(buf, +pvEl.value, 14, S.settings.normalize === false ? 1 : (song.gain || 1)); } catch (e) {}
    };
    p.querySelector('[data-a=x]').onclick = closeModal;
    p.querySelector('[data-a=save]').onclick = async () => {
      song.title = p.querySelector('#si-title').value.trim() || song.title;
      song.artist = p.querySelector('#si-artist').value.trim();
      const grp = p.querySelector('#si-group').value.trim().slice(0, 30);
      if (grp) song.group = grp; else delete song.group;
      song.offset = +off.value;
      const ev = endVal();
      if (ev) song.endAt = ev; else delete song.endAt;
      song.previewStart = +pvEl.value;
      const scv = p.querySelector('#si-scene').value; if (scv) song.scene = scv; else delete song.scene;
      const boxes = [...p.querySelectorAll('#si-friends [data-fid]')];
      if (boxes.length && boxes.some(b => !b.checked)) song.friends = boxes.filter(b => b.checked).map(b => b.dataset.fid); else delete song.friends;
      await DB.put('songs', song);
      closeModal(); renderList(); renderDetail(); toast('저장했어요');
    };
    p.querySelector('#si-regen').onclick = async () => {
      const bpm = +p.querySelector('#si-bpm').value;
      closeModal();
      await regenerate(song, bpm && Math.abs(bpm - song.bpm) > 0.05 ? bpm : null);
    };
    const del = p.querySelector('#si-del');
    if (del) del.onclick = async () => {
      if (!(await confirmBox(`‘${song.title}’과 채보, 기록을 모두 지울까요? 되돌릴 수 없어요.`, '지우기', true))) return;
      await DB.deleteSong(song.id);
      forgetBuffer(song.id);
      S.songs = S.songs.filter(s => s.id !== song.id);
      for (const d of DIFFS) { delete S.charts[DB.chartId(song.id, d.key)]; delete S.scores[DB.chartId(song.id, d.key)]; }
      S.sel = S.songs[0]?.id || null;
      previewStop();
      renderList(); renderDetail(); toast('지웠어요');
    };
  });
}

async function regenerate(song, bpmHint) {
  await resumeCtx();
  previewStop();
  try {
    busy('채보 다시 만드는 중', 0);
    let data, sr;
    if (song.demo) { const def = DEMO_SONGS.find(d => d.id === song.id); const r = renderDemoSong(def); data = r.data; sr = r.sampleRate; }
    else { const buf = await loadSongBuffer(song); data = monoData(buf); sr = buf.sampleRate; }
    const res = await generateAllCharts(data, sr, song.id + (bpmHint ? ':' + bpmHint : ''), { bpmHint, onProgress: p => busy('채보 다시 만드는 중', p) });
    Object.assign(song, { bpm: res.bpm, beats: res.beats, downPhase: res.downPhase, duration: res.duration });
    await DB.put('songs', song);
    await saveCharts(song.id, res.charts, true);
    busy(null);
    renderList(); renderDetail();
    toast(`BPM ${Math.round(res.bpm)}로 채보를 다시 만들었어요`);
  } catch (e) { console.error(e); busy(null); toast('다시 만들지 못했어요'); }
}

// ---------- 채보 편집 ----------
async function editChart(song) {
  previewStop(); previewToken++;
  await resumeCtx();
  busy('편집기 여는 중', 0.3);
  let buffer;
  try { buffer = await loadSongBuffer(song); } catch (e) { busy(null); toast('음악을 불러오지 못했어요'); return; }
  busy(null);
  show('scr-editor');
  const chart = S.charts[DB.chartId(song.id, S.diff)];
  openEditor($('#editor-root'), {
    song, buffer, diff: S.diff, chart, settings: S.settings,
    onSave: async (notes, asDiff) => {
      const id = DB.chartId(song.id, asDiff);
      const rec = { id, songId: song.id, diff: asDiff, notes, level: computeLevel(notes, asDiff), custom: true, updatedAt: Date.now() };
      await DB.put('charts', rec);
      S.charts[id] = rec;
      toast('채보를 저장했어요');
    },
    onTest: (notes, fromT) => {
      const chartTmp = { notes, level: 0 };
      testPlay(song, chartTmp, fromT);
    },
    getChart: (d) => S.charts[DB.chartId(song.id, d)],
    onExit: () => backToSelect(),
  });
}

async function testPlay(song, chart, fromT) {
  const buffer = await loadSongBuffer(song);
  show('scr-game');
  $('#pause-menu').classList.add('hidden');
  if (S.game) S.game.destroy();
  const settings = { ...S.settings, offset: (S.settings.offset || 0) + (song.offset || 0) };
  S.game = new Game($('#game-canvas'), {
    song, chart, buffer, settings, diff: S.diff, practice: { start: Math.max(0, fromT - 1), rate: 1 },
    onPauseChange: (p) => $('#pause-menu').classList.toggle('hidden', !p),
    onEnd: () => { if (S.game) { S.game.destroy(); S.game = null; } show('scr-editor'); },
  });
  const quitHandler = $('#btn-quit').onclick;
  $('#btn-quit').onclick = () => { if (S.game) { S.game.destroy(); S.game = null; } $('#pause-menu').classList.add('hidden'); show('scr-editor'); $('#btn-quit').onclick = quitHandler; };
  S.game.start();
}

// ---------- 설정 ----------
function padLabel(i) {
  return ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L스틱', 'R스틱', '↑', '↓', '←', '→'][i] ?? `버튼${i}`;
}

function settingsDialog() {
  const s = S.settings;
  const sw = (id, on) => `<span class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span></span></span>`;
  const rng = (id, label, min, max, step, val, fmt) => `<div class="row"><label for="${id}">${label}</label><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"><span class="val" id="${id}-v">${fmt(val)}</span></div>`;
  const fmt1 = v => (+v).toFixed(1), fmtPct = v => Math.round(v * 100) + '%', fmtMs = v => `${v}ms`, fmtX = v => (+v).toFixed(2) + '배';
  openModal(`<h3>설정</h3>
    <h4>키 (레인 왼쪽부터)</h4>
    <div class="keys" id="st-keys">${s.keys.map((k, i) => `<button data-i="${i}">${keyLabel(k)}</button>`).join('')}</div>
    <div class="sub-row" style="margin-top:8px"><button class="btn sm ghost" id="st-keys-def">기본값 (S D F J K L)</button><button class="btn sm ghost" id="st-keys-alt">다른 배열 (A S D J K L)</button></div>
    <p class="muted small">버튼을 누른 다음 쓰고 싶은 키를 누르세요. 한글 입력 상태여도 돼요.</p>
    <h4>게임패드 버튼</h4>
    <div class="keys" id="st-pad">${(s.pad || DEFAULTS.pad).map((b, i) => `<button data-i="${i}">${padLabel(b)}</button>`).join('')}</div>
    <p class="muted small" id="st-pad-msg">게임패드를 연결하고 버튼을 한 번 눌러 주세요. 바꿀 칸을 누른 다음 게임패드 버튼을 누르면 돼요. 일시정지는 Start 버튼이에요.</p>
    <h4>플레이</h4>
    ${rng('st-speed', '노트 속도 (클수록 빨라요)', 1, 12, 0.1, s.speed, fmt1)}
    ${rng('st-off', '오프셋 (소리가 늦게 들리면 +)', -300, 300, 1, s.offset, fmtMs)}
    <h4>판정</h4>
    <div class="row"><label for="st-jl">판정 범위</label><select id="st-jl">${Object.entries(JUDGE_LEVELS).map(([k, v]) => `<option value="${k}">${v.name} (PERFECT ±${Math.round(v.perfect * 1000)}ms)</option>`).join('')}</select></div>
    ${rng('st-jo', '판정 타이밍 (늦게 치는 편이면 +, 빨리 치는 편이면 -)', -100, 100, 1, s.judgeOffset || 0, fmtMs)}
    <p class="muted small">판정 범위를 넓히면 조금 어긋나도 PERFECT가 나와요. 판정 타이밍은 노트가 보이는 위치는 그대로 두고, 친 시간을 판정할 때만 옮겨요.</p>
    <h4>그 밖의 플레이 설정</h4>
    ${rng('st-jr', '판정선 높이 (올리기)', 0, 15, 1, s.judgeRaise || 0, v => v + '%')}
    <div class="row"><span>기기 소리 지연 자동 보정</span>${sw('st-autolat', s.autoLatency)}</div>
    <div class="row"><span>체력이 0이 되면 게임 오버</span>${sw('st-go', s.gameOver)}</div>
    <div class="row"><span>좌우 반전 (미러)</span>${sw('st-mirror', s.mirror)}</div>
    <div class="row"><span>레인 섞기 (판마다 레인 순서가 바뀌어요)</span>${sw('st-lr', s.laneRandom)}</div>
    <div class="row"><span>FAST / LATE 표시</span>${sw('st-fl', s.showFastLate)}</div>
    <div class="row"><span>게임 중 최고 기록과 점수 차이 보기</span>${sw('st-pace', s.showPace !== false)}</div>
    <div class="row"><span>가로 모드 (휴대폰에서 게임을 시작하면 전체 화면으로 바꾸고 가로로 고정해요)</span>${sw('st-land', s.landscape !== false)}</div>
    <div class="row"><span>판정선 아래 키 글자 표시</span>${sw('st-sk', s.showKeys)}</div>
    <div class="row"><span>터치: 플릭은 밀어야 인정</span>${sw('st-tf', s.touchFlick)}</div>
    <h4>화면</h4>
    ${rng('st-ns', '노트 두께', 0.6, 1.8, 0.1, s.noteSize, fmtX)}
    ${rng('st-lw', '레인 너비', 0.7, 1.3, 0.05, s.laneWidth, fmtX)}
    ${rng('st-lo', '레인 진하기', 0.2, 1, 0.05, s.laneOpacity, fmtPct)}
    ${rng('st-bd', '배경 어둡게', 0, 0.95, 0.05, s.bgDim, fmtPct)}
    ${rng('st-cov', '레인 가리개 (위쪽 가리기)', 0, 60, 5, s.laneCover || 0, v => v + '%')}
    <h4>배경</h4>
    <div class="row"><label for="st-bgs">배경 모양</label><select id="st-bgs"><option value="pixel">도트 풍경</option><option value="stars">별빛 (예전)</option></select></div>
    <div class="row"><label for="st-scene">도트 풍경 종류</label><select id="st-scene">${Object.entries(SCENE_NAMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
    ${rng('st-pd', '도트 배경 어둡게', 0, 0.8, 0.05, s.pixelDim ?? 0.35, fmtPct)}
    <div class="row"><span>파트너 <small class="muted">도트 포켓몬 사진으로 등록한 파트너가 배경 풀밭에 나오고, 곡을 할수록 자라요.</small></span><button class="btn sm" id="st-open-pt">파트너 창 열기</button></div>
    <h4>무대</h4>
    <div class="row"><label for="st-stage">무대 모양</label><select id="st-stage"><option value="deep">깊은 원근 (레인이 멀리 한 점으로 모여요)</option><option value="classic">예전 무대</option></select></div>
    <div class="row"><label for="st-np">노트 색</label><select id="st-np"><option value="basic">기본</option><option value="clear">색 구분 쉽게 (모양 표시 더하기)</option></select></div>
    <div class="row"><span>큰 글씨 (메뉴 글자를 크게)</span>${sw('st-big', s.bigText)}</div>
    <div class="row"><label for="st-theme">화면 색 테마</label><select id="st-theme">${THEMES.map(t => `<option value="${t[0]}">${t[1]}</option>`).join('')}</select></div>
    <div class="row"><span>파트너 사진 <small class="muted">좋아하는 포켓몬 사진을 넣으면 게임 화면 구석에서 같이 박자를 타요</small></span><span class="partner-ctl"><img id="st-partner-img" alt="" class="${localStorage.getItem(PARTNER_KEY) ? '' : 'hidden'}" src="${localStorage.getItem(PARTNER_KEY) || ''}"><label class="btn sm" for="st-partner-file">고르기</label><input type="file" id="st-partner-file" accept="image/*" hidden><button class="btn sm ghost ${localStorage.getItem(PARTNER_KEY) ? '' : 'hidden'}" id="st-partner-del">빼기</button></span></div>
    <div class="row"><span>박자에 맞춰 판정선 반짝이기</span>${sw('st-bp', s.beatPulse !== false)}</div>
    <div class="row"><label for="st-fx">타격 효과</label><select id="st-fx"><option value="2">보통</option><option value="1">적게</option><option value="0">끄기</option></select></div>
    <h4>소리</h4>
    ${rng('st-mv', '음악 크기', 0, 1, 0.05, s.musicVol, fmtPct)}
    ${rng('st-sv', '타격음 크기', 0, 1, 0.05, s.sfxVol, fmtPct)}
    <div class="row"><span>타격음</span>${sw('st-hs', s.hitSound)}</div>
    <div class="row"><label for="st-hst">타격음 종류</label><select id="st-hst"><option value="basic">기본</option><option value="clap">박수</option><option value="drum">북</option><option value="bell">방울</option><option value="soft">부드럽게</option></select></div>
    <div class="row"><span>곡 선택 때 미리듣기</span>${sw('st-pv', s.preview)}</div>
    <div class="row"><span>곡마다 소리 크기 맞추기</span>${sw('st-norm', s.normalize !== false)}</div>
    <div class="modal-actions"><button class="btn ghost" id="st-reset">모두 기본값</button><button class="btn primary" data-a="x">닫기</button></div>`, (p) => {
    p.querySelector('#st-fx').value = String(s.effects);
    const bindR = (id, key, fmt, num = true) => {
      const el = p.querySelector('#' + id);
      el.oninput = () => { s[key] = num ? +el.value : el.value; p.querySelector('#' + id + '-v').textContent = fmt(el.value); persist(); applyVolumes(); };
    };
    bindR('st-speed', 'speed', fmt1); bindR('st-off', 'offset', fmtMs); bindR('st-jo', 'judgeOffset', fmtMs);
    const jl = p.querySelector('#st-jl'); jl.value = s.judgeLevel || 'normal';
    jl.onchange = () => { s.judgeLevel = jl.value; persist(); renderDetail(); }; bindR('st-ns', 'noteSize', fmtX); bindR('st-lw', 'laneWidth', fmtX);
    bindR('st-lo', 'laneOpacity', fmtPct); bindR('st-bd', 'bgDim', fmtPct); bindR('st-mv', 'musicVol', fmtPct); bindR('st-sv', 'sfxVol', fmtPct); bindR('st-jr', 'judgeRaise', v => v + '%'); bindR('st-cov', 'laneCover', v => v + '%');
    const bindS = (id, key) => { const el = p.querySelector('#' + id); el.onchange = () => { s[key] = el.checked; persist(); if (key === 'preview' && !el.checked) previewStop(); }; };
    bindS('st-autolat', 'autoLatency'); bindS('st-go', 'gameOver'); bindS('st-mirror', 'mirror'); bindS('st-fl', 'showFastLate'); bindS('st-sk', 'showKeys'); bindS('st-tf', 'touchFlick'); bindS('st-hs', 'hitSound'); bindS('st-pv', 'preview'); bindS('st-norm', 'normalize'); bindS('st-bp', 'beatPulse'); bindS('st-lr', 'laneRandom'); bindS('st-big', 'bigText'); bindS('st-pace', 'showPace'); bindS('st-land', 'landscape');
    p.querySelector('#st-big').addEventListener('change', applyTheme);
    p.querySelector('#st-fx').onchange = (e) => { s.effects = +e.target.value; persist(); };
    const pf = p.querySelector('#st-partner-file'), pimg = p.querySelector('#st-partner-img'), pdel = p.querySelector('#st-partner-del');
    pf.onchange = async () => {
      const f = pf.files?.[0]; if (!f) return;
      try {
        await setPartnerFile(f);
        pimg.src = localStorage.getItem(PARTNER_KEY); pimg.classList.remove('hidden'); pdel.classList.remove('hidden');
        toast('파트너 사진을 넣었어요');
      } catch (e) { toast('이 사진은 쓸 수 없어요. 다른 사진을 골라 주세요.'); }
      pf.value = '';
    };
    pdel.onclick = () => { clearPartner(); pimg.classList.add('hidden'); pdel.classList.add('hidden'); };
    const hst = p.querySelector('#st-hst'); hst.value = s.hitStyle || 'basic';
    hst.onchange = async () => { s.hitStyle = hst.value; persist(); applyVolumes(); try { await resumeCtx(); playHit('tap'); } catch (e) {} };
    const bgsEl = p.querySelector('#st-bgs'); bgsEl.value = s.bgStyle || 'pixel';
    bgsEl.onchange = () => { s.bgStyle = bgsEl.value; persist(); };
    const scEl = p.querySelector('#st-scene'); scEl.value = s.bgScene || 'auto';
    scEl.onchange = () => { s.bgScene = scEl.value; persist(); };
    bindR('st-pd', 'pixelDim', fmtPct);
    p.querySelector('#st-open-pt').onclick = () => { closeModal(); partnersDialog(); };
    const stEl = p.querySelector('#st-stage'); stEl.value = s.stage || 'deep';
    stEl.onchange = () => { s.stage = stEl.value; persist(); };
    const npEl = p.querySelector('#st-np'); npEl.value = s.notePalette || 'basic';
    npEl.onchange = () => { s.notePalette = npEl.value; persist(); };
    const thEl = p.querySelector('#st-theme'); thEl.value = s.theme || 'night';
    thEl.onchange = () => { s.theme = thEl.value; persist(); applyTheme(); };
    // 키 바꾸기
    let waiting = null;
    const keysEl = p.querySelector('#st-keys');
    const redrawKeys = () => keysEl.querySelectorAll('button').forEach((b, i) => { b.textContent = keyLabel(s.keys[i]); b.classList.remove('wait'); });
    keysEl.querySelectorAll('button').forEach(b => b.onclick = () => { redrawKeys(); waiting = +b.dataset.i; b.textContent = '…'; b.classList.add('wait'); });
    const onKey = (e) => {
      if (waiting == null) return;
      e.preventDefault(); e.stopPropagation();
      if (e.code === 'Escape') { waiting = null; redrawKeys(); return; }
      const other = s.keys.indexOf(e.code);
      if (other >= 0 && other !== waiting) s.keys[other] = s.keys[waiting]; // 겹치면 서로 바꾸기
      s.keys[waiting] = e.code; waiting = null; persist(); redrawKeys();
    };
    window.addEventListener('keydown', onKey, true);
    const obs = new MutationObserver(() => { if (!document.body.contains(keysEl)) { window.removeEventListener('keydown', onKey, true); obs.disconnect(); renderDetail(); } });
    obs.observe(document.body, { childList: true, subtree: true });
    // 게임패드 버튼 바꾸기
    const padEl = p.querySelector('#st-pad');
    let padWait = null, padTimer = null;
    const redrawPad = () => padEl.querySelectorAll('button').forEach((b, i) => { b.textContent = padLabel(s.pad[i]); b.classList.remove('wait'); });
    const stopPad = () => { clearInterval(padTimer); padTimer = null; padWait = null; };
    padEl.querySelectorAll('button').forEach(b => b.onclick = () => {
      redrawPad(); stopPad();
      if (!navigator.getGamepads) { toast('이 브라우저는 게임패드를 못 써요'); return; }
      padWait = +b.dataset.i; b.textContent = '…'; b.classList.add('wait');
      let base = null;
      padTimer = setInterval(() => {
        if (!document.body.contains(padEl)) { stopPad(); return; }
        const gp = [...(navigator.getGamepads() || [])].find(x => x && x.connected);
        if (!gp) { p.querySelector('#st-pad-msg').textContent = '게임패드가 아직 안 보여요. 연결한 다음 아무 버튼이나 한 번 눌러 주세요.'; return; }
        const now = gp.buttons.map(x => x.pressed || x.value > 0.5);
        if (!base) { base = now; return; }
        const i = now.findIndex((v, k) => v && !base[k] && k !== 9);
        base = now;
        if (i < 0) return;
        const other = s.pad.indexOf(i);
        if (other >= 0 && other !== padWait) s.pad[other] = s.pad[padWait];
        s.pad[padWait] = i; persist(); stopPad(); redrawPad();
      }, 30);
    });
    p.querySelector('#st-keys-def').onclick = () => { s.keys = DEFAULTS.keys.slice(); persist(); redrawKeys(); };
    p.querySelector('#st-keys-alt').onclick = () => { s.keys = ['KeyA', 'KeyS', 'KeyD', 'KeyJ', 'KeyK', 'KeyL']; persist(); redrawKeys(); };
    p.querySelector('#st-reset').onclick = async () => {
      const keep = { lastSong: s.lastSong, lastDiff: s.lastDiff };
      Object.assign(s, JSON.parse(JSON.stringify(DEFAULTS)), keep);
      persist(); applyVolumes(); applyTheme(); settingsDialog();
    };
    p.querySelector('[data-a=x]').onclick = closeModal;
  });
}

// ---------- 박자 맞추기 ----------
function calibrateDialog() {
  previewStop();
  const BPM = 100, beat = 60 / BPM, total = 20;
  let clicks = [], taps = [], running = false, timer = 0;
  openModal(`<h3>박자 맞추기</h3>
    <p>‘시작’을 누르면 딸깍 소리가 ${total}번 나요. 소리에 맞춰 <b>스페이스바</b>나 아래 원을 눌러 주세요. 처음 4번은 연습이에요.</p>
    <div class="calib-dot" id="cb-dot" role="button" tabindex="0">탭</div>
    <p class="center muted" id="cb-msg" style="text-align:center">준비되면 시작을 누르세요</p>
    <div class="modal-actions"><button class="btn" data-a="x">닫기</button><button class="btn primary" id="cb-go">시작</button></div>
    <span data-sticky hidden></span>`, (p) => {
    const dot = p.querySelector('#cb-dot'), msg = p.querySelector('#cb-msg');
    const c = getCtx();
    const tap = (perfMs) => {
      if (!running) return;
      const ctxT = c.currentTime - (performance.now() - perfMs) / 1000;
      taps.push(ctxT);
      dot.classList.add('flash'); setTimeout(() => dot.classList.remove('flash'), 80);
    };
    dot.onpointerdown = (e) => { e.preventDefault(); tap(e.timeStamp); };
    const onKey = (e) => { if (e.code === 'Space' || S.settings.keys.includes(e.code)) { e.preventDefault(); if (!e.repeat) tap(e.timeStamp); } };
    window.addEventListener('keydown', onKey);
    const cleanup = () => { window.removeEventListener('keydown', onKey); clearTimeout(timer); running = false; };
    p.querySelector('[data-a=x]').onclick = () => { cleanup(); closeModal(); };
    p.querySelector('#cb-go').onclick = async () => {
      await resumeCtx();
      taps = []; clicks = [];
      const t0 = c.currentTime + 0.6;
      for (let i = 0; i < total; i++) { clicks.push(t0 + i * beat); scheduleClick(t0 + i * beat, i % 4 === 0); }
      running = true; msg.textContent = '소리에 맞춰 눌러 주세요';
      timer = setTimeout(() => {
        running = false;
        const errs = [];
        for (const t of taps) {
          let best = null;
          for (let i = 4; i < clicks.length; i++) if (best == null || Math.abs(t - clicks[i]) < Math.abs(best)) best = t - clicks[i];
          if (best != null && Math.abs(best) < beat * 0.4) errs.push(best);
        }
        if (errs.length < 8) { msg.textContent = '누른 횟수가 적어요. 다시 해 볼까요?'; return; }
        errs.sort((a, b) => a - b);
        const trimmed = errs.slice(Math.floor(errs.length * 0.15), Math.ceil(errs.length * 0.85));
        const mean = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
        const lat = S.settings.autoLatency ? outputLatency() : 0;
        const off = Math.round((mean - lat) * 1000);
        msg.innerHTML = `측정 결과 오프셋 <b>${off}ms</b> 가 좋아 보여요. <button class="btn sm primary" id="cb-apply">적용</button>`;
        p.querySelector('#cb-apply').onclick = () => { S.settings.offset = clamp(off, -300, 300); persist(); msg.textContent = `오프셋을 ${S.settings.offset}ms로 바꿨어요`; renderDetail(); };
      }, (0.6 + total * beat + 0.8) * 1000);
    };
  });
}

// ---------- 백업 ----------
// ---------- 기록 ----------
function statsDialog() {
  const h = loadHistory();
  const totalSec = h.reduce((a, x) => a + (x.sec || 0), 0);
  const best = Object.values(S.scores).filter(x => x.score > 0);
  const rc = { SS: 0, S: 0, A: 0, B: 0, C: 0, D: 0 };
  for (const b of best) rc[rankOf(b.score)]++;
  const earned = earnedBadges({ h, songs: S.songs, daily: loadDaily() });
  const fcN = best.filter(b => b.fc).length, apN = best.filter(b => b.ap).length;
  const hm = totalSec >= 3600 ? `${Math.floor(totalSec / 3600)}시간 ${Math.floor(totalSec % 3600 / 60)}분` : `${Math.floor(totalSec / 60)}분 ${totalSec % 60}초`;
  // 많이 한 곡
  const cnt = new Map();
  for (const x of h) cnt.set(x.s, (cnt.get(x.s) || 0) + 1);
  const titleOf = (id, fallback) => S.songs.find(s => s.id === id)?.title || fallback || '지운 곡';
  const top = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([id, n]) => `<li>${escapeHtml(titleOf(id, h.find(x => x.s === id)?.n))} <span class="muted">${n}번</span></li>`).join('');
  const recent = h.slice(-15).reverse().map(x => {
    const d = DIFFS.find(dd => dd.key === x.d) || DIFFS[1];
    const when = new Date(x.t);
    const mark = x.ap ? ' <span class="badge ap sm">AP</span>' : x.fc ? ' <span class="badge fc sm">FC</span>' : '';
    return `<div class="hist-row"><span class="hr-rank r-${x.r}">${x.r}</span><span class="hr-title">${escapeHtml(titleOf(x.s, x.n))}<small style="color:${d.color}"> ${d.name}</small></span><span class="hr-score">${(x.sc || 0).toLocaleString()}${mark}</span><span class="muted small">${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}</span></div>`;
  }).join('');
  openModal(`<h3>내 기록</h3>
    <div class="stat-grid">
      <div><small>플레이</small><b>${h.length}판</b></div>
      <div><small>플레이한 시간</small><b>${hm}</b></div>
      <div><small>FULL COMBO</small><b>${fcN}개</b></div>
      <div><small>ALL PERFECT</small><b>${apN}개</b></div>
    </div>
    <h4>난이도별 클리어</h4>
    ${clearTableHtml()}
    <h4>난이도별 최고 랭크</h4>
    <div class="rank-bars">${Object.entries(rc).map(([k, v]) => `<div><span class="r-${k}">${k}</span><b>${v}</b></div>`).join('')}</div>
    ${top ? `<h4>많이 한 곡</h4><ol class="top-songs">${top}</ol>` : ''}
    <h4>배지 <span class="muted small">${earned.size} / ${BADGES.length}</span></h4>
    <div class="bdg-grid">${BADGES.map(b => badgeHtml(b, earned.has(b.id))).join('')}</div>
    <h4>최근 플레이</h4>
    <div class="hist">${recent || '<p class="muted">아직 플레이 기록이 없어요. 한 판 해 보세요!</p>'}</div>
    <div class="modal-actions"><button class="btn primary" data-a="x">닫기</button></div>`, (p) => {
    p.querySelector('[data-a=x]').onclick = closeModal;
  });
}

// 난이도마다 클리어, 풀콤보, 올퍼펙트 곡 수 (채보가 있는 곡 기준)
function clearTableHtml() {
  const rows = DIFFS.map(d => {
    let total = 0, clear = 0, fc = 0, ap = 0;
    for (const song of S.songs) {
      const id = DB.chartId(song.id, d.key);
      if (!S.charts[id]) continue;
      total++;
      const b = S.scores[id];
      if (b && b.score > 0) clear++;
      if (b?.fc) fc++;
      if (b?.ap) ap++;
    }
    if (!total) return '';
    const pct = Math.round((clear / total) * 100);
    return `<div class="ct-row"><span class="ct-d" style="color:${d.color}">${d.name}</span>
      <span class="ct-bar"><i style="width:${pct}%;background:${d.color}"></i></span>
      <span class="ct-n">클리어 ${clear}/${total}</span><span class="ct-n">FC ${fc}</span><span class="ct-n">AP ${ap}</span></div>`;
  }).join('');
  return rows ? `<div class="clear-table">${rows}</div>` : '<p class="muted small">아직 채보가 있는 곡이 없어요.</p>';
}

function backupDialog() {
  openModal(`<h3>백업</h3>
    <p class="muted small">채보, 기록, 곡 이름, 설정을 글자로 내보내요. 음악 파일과 사진은 크기가 커서 빠져요. 같은 음악 파일을 다시 추가하면 채보와 기록이 그 곡에 다시 붙어요.</p>
    ${CLOUD?.status.on ? `<p class="small cloud-note">${escapeHtml(cloudStatusText(CLOUD.status))}. 기록, 보석, 파트너, 설정, 직접 편집한 채보는 Claude 계정에 저장돼서 크롬이나 다른 기기에서 같은 계정으로 열면 이어져요. 음악 파일과 곡 사진(자켓, 배경), 구석 파트너 사진은 크기가 커서 이 기기에만 있어요. 다른 기기에서 같은 음악 파일을 넣으면 채보와 기록이 그 곡에 다시 붙어요.</p>` : ''}
    <div class="sub-row"><button class="btn sm" id="bk-make">내보내기 글자 만들기</button><button class="btn sm" id="bk-copy">복사</button><button class="btn sm" id="bk-dl">파일로 저장</button></div>
    <textarea id="bk-text" placeholder="여기에 백업 글자가 나와요. 가져올 때는 백업 글자를 붙여 넣고 ‘가져오기’를 누르세요." style="margin-top:10px"></textarea>
    <div class="sub-row" style="margin-top:8px"><button class="btn sm primary" id="bk-import">가져오기</button><label class="btn sm" for="bk-file">파일에서 가져오기</label><input type="file" id="bk-file" accept=".json,application/json" hidden></div>
    <div class="modal-actions"><button class="btn" data-a="x">닫기</button></div>`, (p) => {
    const ta = p.querySelector('#bk-text');
    const make = () => {
      const data = {
        app: 'pokerhythm', v: 1, at: new Date().toISOString(), settings: S.settings,
        songs: S.songs.map(s => ({ id: s.id, title: s.title, artist: s.artist, offset: s.offset, bpm: s.bpm, plays: s.plays, fav: !!s.fav, group: s.group, endAt: s.endAt, previewStart: s.previewStart })),
        charts: Object.values(S.charts).filter(c => c.custom), scores: Object.values(S.scores),
        history: loadHistory(),
      };
      ta.value = JSON.stringify(data);
      return ta.value;
    };
    p.querySelector('#bk-make').onclick = make;
    p.querySelector('#bk-copy').onclick = async () => { const v = ta.value || make(); try { await navigator.clipboard.writeText(v); toast('복사했어요'); } catch (e) { ta.select(); toast('글자를 길게 눌러 복사해 주세요'); } };
    p.querySelector('#bk-dl').onclick = () => {
      const v = ta.value || make();
      saveBlob(new Blob([v], { type: 'application/json' }), `pokerhythm-backup-${new Date().toLocaleDateString('sv')}.json`)
        .catch(() => toast('여기서는 파일 저장이 안 돼요. 복사를 써 주세요'));
    };
    const doImport = async (text) => {
      let data;
      try { data = JSON.parse(text); } catch (e) { toast('백업 글자가 올바르지 않아요'); return; }
      if (!data || data.app !== 'pokerhythm') { toast('이 게임의 백업이 아니에요'); return; }
      let nC = 0, nS = 0;
      for (const c of data.charts || []) { if (c && c.id && Array.isArray(c.notes)) { await DB.put('charts', c); S.charts[c.id] = c; nC++; } }
      for (const sc of data.scores || []) { if (sc && sc.id) { const cur = S.scores[sc.id]; if (!cur || (sc.score || 0) > (cur.score || 0)) { await DB.put('scores', sc); S.scores[sc.id] = sc; nS++; } } }
      const pending = loadPendingMeta();
      for (const meta of data.songs || []) {
        const s = S.songs.find(x => x.id === meta.id);
        if (s) { applySongMeta(s, meta); await DB.put('songs', s); }
        else if (meta.id) pending[meta.id] = meta; // 나중에 같은 음악을 넣으면 붙여요
      }
      savePendingMeta(pending);
      if (data.settings) { Object.assign(S.settings, data.settings); persist(); applyVolumes(); applyTheme(); }
      if (Array.isArray(data.history) && data.history.length) {
        const seen = new Set(loadHistory().map(x => x.t + ':' + x.s));
        const merged = loadHistory().concat(data.history.filter(x => x && x.t && !seen.has(x.t + ':' + x.s))).sort((a, b) => a.t - b.t);
        saveHistory(merged);
      }
      renderList(); renderDetail();
      toast(`채보 ${nC}개, 기록 ${nS}개를 가져왔어요`);
    };
    p.querySelector('#bk-import').onclick = () => doImport(ta.value);
    p.querySelector('#bk-file').onchange = async (e) => { const f = e.target.files[0]; if (f) doImport(await f.text()); };
    p.querySelector('[data-a=x]').onclick = closeModal;
  });
}


// ---------- 계정 저장 (Claude 게임 페이지에서 열었을 때만) ----------
// 기기마다 다른 설정(소리 지연, 키, 화면 방향)은 계정에 올리지 않아요
const DEVICE_SETTINGS = ['offset', 'judgeOffset', 'keys', 'pad', 'lastSong', 'landscape'];
const songMeta = (s) => ({ title: s.title, artist: s.artist, offset: s.offset, fav: !!s.fav, group: s.group, endAt: s.endAt, previewStart: s.previewStart, plays: s.plays || 0 });
const spriteCache = {};
const betterScore = (a, b) => {
  const hi = (a.score || 0) >= (b.score || 0) ? a : b;
  return { ...hi, fc: !!(a.fc || b.fc), ap: !!(a.ap || b.ap), maxCombo: Math.max(a.maxCombo || 0, b.maxCombo || 0), plays: Math.max(a.plays || 0, b.plays || 0) };
};
const partnerProg = (p) => (p.level || 1) * 1e6 + (p.exp || 0);
const walletProg = (w) => (w.earned || 0) + (w.pulls || 0) * 50;
let CLOUD = null;
function cloudStatusText(st) {
  if (!st.on) return '';
  if (st.error) return `계정 저장: ${st.error}`;
  if (!st.last) return '계정 저장: 연결 중…';
  const t = new Date(st.last);
  return `계정 저장 켜짐 · ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} 저장`;
}
function startCloudSync() {
  CLOUD = createCloud({
    sections: {
      settings: {
        get: () => { const o = { ...S.settings }; for (const k of DEVICE_SETTINGS) delete o[k]; return o; },
        set: (d) => { const o = { ...d }; for (const k of DEVICE_SETTINGS) delete o[k]; Object.assign(S.settings, o); persist(); applyTheme(); applyVolumes(); },
      },
      songs: {
        get: () => { const m = { ...loadPendingMeta() }; for (const s of S.songs) m[s.id] = songMeta(s); return m; },
        set: async (m) => {
          const pend = loadPendingMeta();
          for (const [id, meta] of Object.entries(m || {})) {
            const s = S.songs.find(x => x.id === id);
            if (s) { if (JSON.stringify(songMeta(s)) !== JSON.stringify(meta)) { applySongMeta(s, meta); await DB.put('songs', s); } }
            else pend[id] = meta;
          }
          savePendingMeta(pend);
        },
        merge: (l, r, { localDirty, remoteChanged }) => {
          const out = { ...l, ...r };
          for (const [id, lm] of Object.entries(l)) {
            const rm = r[id];
            if (!rm) continue;
            const pick = localDirty && !remoteChanged ? lm : rm;
            out[id] = { ...pick, plays: Math.max(lm.plays || 0, rm.plays || 0) };
          }
          return out;
        },
      },
      scores: {
        get: () => ({ ...S.scores }),
        set: async (m) => {
          for (const [id, rec] of Object.entries(m || {})) {
            if (JSON.stringify(S.scores[id] || null) === JSON.stringify(rec)) continue;
            await DB.put('scores', rec); S.scores[id] = rec;
          }
        },
        merge: (l, r) => { const out = { ...r }; for (const [id, a] of Object.entries(l)) out[id] = r[id] ? betterScore(a, r[id]) : a; return out; },
      },
      history: {
        get: () => loadHistory(),
        set: (h) => saveHistory(Array.isArray(h) ? h : []),
        merge: (l, r) => {
          const seen = new Set(), out = [];
          for (const x of [...(r || []), ...(l || [])]) { if (!x || !x.t) continue; const k = x.t + ':' + x.s; if (seen.has(k)) continue; seen.add(k); out.push(x); }
          return out.sort((a, b) => a.t - b.t).slice(-500);
        },
      },
      partners: {
        // 도트 그림은 sprites 목록에 따로 저장해요
        get: () => PT.loadPartners().map(p => ({ ...p, url: undefined })),
        set: (list) => {
          const cur = Object.fromEntries(PT.loadPartners().map(p => [p.id, p.url]));
          const out = (list || []).map(p => ({ ...p, url: PT.isBuiltin(p) ? undefined : (cur[p.id] || spriteCache[p.id]) }))
            .filter(p => PT.isBuiltin(p) || p.url);
          PT.savePartners(out);
        },
        merge: (l, r, { localDirty, remoteChanged }) => {
          const m = new Map((r || []).map(p => [p.id, p]));
          for (const a of l || []) {
            const b = m.get(a.id);
            if (!b) { m.set(a.id, a); continue; }
            const base = localDirty && !remoteChanged ? a : b;
            const hi = partnerProg(a) >= partnerProg(b) ? a : b;
            m.set(a.id, { ...base, level: hi.level, exp: hi.exp, bond: Math.max(a.bond || 0, b.bond || 0), plays: Math.max(a.plays || 0, b.plays || 0), owned: !!(a.owned || b.owned) });
          }
          return [...m.values()];
        },
      },
      team: { get: () => PT.loadTeam(), set: (ids) => PT.saveTeam(Array.isArray(ids) ? ids : []) },
      wallet: {
        get: () => PT.loadWallet(),
        set: (w) => PT.saveWallet(w),
        // 두 곳에서 다 바뀌었으면 더 많이 진행한 쪽으로 (처음 클리어 기록은 합쳐요)
        resolve: (l, r) => { const hi = walletProg(l) >= walletProg(r) ? l : r; return { ...hi, firstClears: { ...(r.firstClears || {}), ...(l.firstClears || {}) } }; },
      },
      daily: { get: () => loadDaily(), set: (d) => saveDaily(d || {}) },
    },
    lists: {
      sprites: {
        get: () => { const o = {}; for (const p of PT.loadPartners()) if (!PT.isBuiltin(p) && p.url) o[p.id] = { url: p.url }; return o; },
        set: (id, item) => { if (item && typeof item.url === 'string' && item.url.startsWith('data:image/')) spriteCache[id] = item.url; },
      },
      charts: {
        get: () => { const o = {}; for (const c of Object.values(S.charts)) if (c.custom) o[c.id] = c; return o; },
        set: async (id, c) => { if (!c || !Array.isArray(c.notes)) return; const rec = { ...c, id }; await DB.put('charts', rec); S.charts[id] = rec; },
        newer: (a, b) => (a.updatedAt || 0) > (b.updatedAt || 0),
      },
    },
    isBusy: () => !!(S.game && S.game.state === 'playing') || !$('#busy').classList.contains('hidden'),
    onApplied: () => {
      if ($('#scr-select').classList.contains('active')) { renderList(); renderDetail(); }
      updateGemChip();
    },
    onStatus: (st) => {
      const el = $('#cloud-status'); if (el) el.textContent = cloudStatusText(st);
      if (st.on && st.last && st.first) {
        let seen = false; try { seen = !!localStorage.getItem('pokerhythm-cloud-hello'); } catch (e) {}
        if (st.pulled) toast('Claude 계정에 저장된 진행 정보를 불러왔어요', 3500);
        else if (!seen) toast('진행 정보를 Claude 계정에 저장해요. 크롬에서 열어도 이어져요', 3500);
        try { localStorage.setItem('pokerhythm-cloud-hello', '1'); } catch (e) {}
      }
    },
  });
  CLOUD.start().catch(() => {});
}

// ---------- 시작 ----------
$('#file-add').addEventListener('change', (e) => { importFiles(e.target.files); e.target.value = ''; });
$('#btn-settings').onclick = settingsDialog;
$('#btn-calib').onclick = calibrateDialog;
$('#btn-partners').onclick = () => partnersDialog();
$('#btn-gacha').onclick = () => gachaDialog();
updateGemChip();
$('#btn-backup').onclick = backupDialog;
$('#btn-stats').onclick = statsDialog;

// 결과 화면 / 일시정지 키
window.addEventListener('keydown', (e) => {
  if (!$('#modal').classList.contains('hidden')) return;
  if ($('#scr-result').classList.contains('active')) {
    if (e.key === 'Enter') { e.preventDefault(); $('#res-retry')?.click(); }
    else if (e.key === 'Escape') { e.preventDefault(); $('#res-back')?.click(); }
  } else if ($('#scr-game').classList.contains('active') && !$('#pause-menu').classList.contains('hidden')) {
    if (e.code === 'KeyR') { e.preventDefault(); $('#btn-retry').click(); }
    else if (e.code === 'KeyQ') { e.preventDefault(); $('#btn-quit').click(); }
  }
});

// 끌어다 놓기
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if ($('#scr-select').classList.contains('active')) { dragDepth++; document.body.classList.add('dragging'); e.preventDefault(); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  if ($('#scr-select').classList.contains('active') && e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
});

// 곡 선택 화면 키보드: 위/아래로 곡, 좌/우로 난이도, 엔터로 플레이
window.addEventListener('keydown', (e) => {
  if (!$('#scr-select').classList.contains('active') || !$('#modal').classList.contains('hidden')) return;
  if (e.target.matches?.('input, select, textarea')) return;
  const list = sortedSongs();
  const i = list.findIndex(s => s.id === S.sel);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = list[clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, list.length - 1)];
    if (n) { selectSong(n.id); document.querySelector(`.song-item[data-id="${CSS.escape(n.id)}"]`)?.scrollIntoView?.({ block: 'nearest' }); }
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const di = DIFFS.findIndex(d => d.key === S.diff);
    S.diff = DIFFS[clamp(di + (e.key === 'ArrowRight' ? 1 : -1), 0, DIFFS.length - 1)].key;
    S.settings.lastDiff = S.diff; persist(); renderDetail(); renderList();
  } else if (e.key === 'Enter' && !e.target.closest?.('.song-item') && !e.target.matches?.('button, label')) {
    e.preventDefault(); startGame();
  }
});

async function boot() {
  applyTheme();
  $('#title-status').textContent = '불러오는 중…';
  const ok = await DB.initDB();
  await loadAll();
  $('#title-status').textContent = ok ? '' : '이 브라우저에서는 곡이 저장되지 않아요 (창을 닫으면 사라져요)';
  startCloudSync();
  $('#btn-start').onclick = async () => {
    await resumeCtx();
    applyVolumes();
    await ensureDemos();
    if (S.settings.lastSong && S.songs.find(s => s.id === S.settings.lastSong)) S.sel = S.settings.lastSong;
    show('scr-select');
    renderList();
    selectSong(S.sel || sortedSongs()[0]?.id);
  };
}
boot();
{ const v = document.getElementById('app-version'); if (v) v.textContent = `버전 ${VERSION} · ${VERSION_DATE}`; }

// ---------- 전체 화면과 가로 모드 ----------
const isTouchPhone = () => typeof screen !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
const canFs = () => (document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? true) !== false && !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
// 다른 페이지(Claude 앱 등) 안에 들어 있는지
const inFrame = (() => { try { return window.top !== window.self; } catch (e) { return true; } })();
// 크롬에서 열 게임 주소 (게임 페이지)
const GAME_URL = 'https://claude.ai/artifact/Ntbmiz2BTMNJjUwqCyaWAX';
// 가로로 고정 (전체 화면일 때만 되는 휴대폰이 많아요)
function lockLandscape() {
  try { const p = screen.orientation?.lock?.('landscape'); if (p && p.catch) p.catch(() => {}); } catch (e) {}
}
async function enterFull(landscape) {
  const el = document.documentElement;
  if (!canFs()) return false;
  try {
    if (!fsEl()) {
      const req = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen?.();
      if (req && req.then) await req;
    }
    if (landscape) lockLandscape();
    return true;
  } catch (e) { return false; }
}
// 진짜 전체 화면이 막힌 곳에서는 '꽉 찬 화면': 보이는 영역을 게임이 다 채워요
const fakeOn = () => document.documentElement.classList.contains('fake-fs');
function setFake(on) {
  document.documentElement.classList.toggle('fake-fs', on);
  if (on) { try { window.scrollTo(0, 0); } catch (e) {} lockLandscape(); }
  updateFsButtons();
  window.dispatchEvent(new Event('resize'));
}
async function toggleFull() {
  if (fsEl()) {
    try { screen.orientation?.unlock?.(); } catch (e) {}
    try { await (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen?.()); } catch (e) {}
    return;
  }
  if (fakeOn()) { setFake(false); return; }
  const ok = await enterFull(S.settings.landscape !== false && isTouchPhone());
  if (!ok) {
    setFake(true);
    toast(inFrame ? '여기서는 꽉 찬 화면으로 했어요. 크롬에서 열면 진짜 전체 화면이 돼요' : '여기서는 꽉 찬 화면으로 했어요', 3500);
  }
}
function updateFsButtons() {
  document.querySelectorAll('[data-fs]').forEach(b => {
    b.textContent = fsEl() ? '전체 화면 끄기' : fakeOn() ? '꽉 찬 화면 끄기' : '전체 화면';
    b.classList.remove('hidden');
  });
  document.querySelectorAll('[data-chrome]').forEach(b => b.classList.toggle('hidden', !inFrame));
}
// 크롬에서 열기: 안드로이드는 크롬을 바로 여는 링크, 안 되면 주소를 복사해서 붙여 넣게
function chromeDialog() {
  const android = /Android/i.test(navigator.userAgent);
  const intent = `intent://${GAME_URL.replace(/^https:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(GAME_URL)};end`;
  openModal(`<h3>크롬에서 열기</h3>
    <p class="muted small">크롬에서 열면 진짜 전체 화면과 가로 고정이 돼요. 게임 페이지는 나만 볼 수 있어서, 크롬에서도 같은 Claude 계정으로 로그인돼 있어야 열려요. 곡과 기록은 크롬 쪽에 따로 저장돼요(옮길 때는 설정의 백업을 써요).</p>
    <div class="sub-row"><a class="btn primary" id="ch-open" href="${android ? intent : GAME_URL}" target="_blank" rel="noopener">크롬에서 열기</a><button class="btn" id="ch-copy">주소 복사</button></div>
    <input id="ch-url" class="ch-url" readonly value="${GAME_URL}" aria-label="게임 주소">
    <div class="modal-actions"><button class="btn" data-a="x">닫기</button></div>`, (p) => {
    p.querySelector('[data-a=x]').onclick = closeModal;
    const inp = p.querySelector('#ch-url');
    p.querySelector('#ch-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(GAME_URL); toast('주소를 복사했어요. 크롬 주소창에 붙여 넣어 주세요'); }
      catch (e) { inp.focus(); inp.select(); toast('주소를 길게 눌러 복사해 주세요'); }
    };
  });
}
document.querySelectorAll('[data-fs]').forEach(b => b.onclick = () => toggleFull());
document.querySelectorAll('[data-chrome]').forEach(b => b.onclick = () => chromeDialog());
document.addEventListener('fullscreenchange', updateFsButtons);
document.addEventListener('webkitfullscreenchange', updateFsButtons);
updateFsButtons();

// 게임 중 세로 화면이면 가로로 돌려 달라고 안내하고 잠시 멈춰요
let portraitOk = false;
function checkRotate() {
  const hint = $('#rotate-hint');
  const inGame = $('#scr-game').classList.contains('active');
  const portrait = !!window.matchMedia?.('(orientation: portrait)').matches;
  const show = inGame && portrait && !portraitOk && S.settings.landscape !== false && isTouchPhone();
  hint.classList.toggle('hidden', !show);
  if (show && S.game && S.game.state === 'playing') S.game.pause();
}
$('#rh-portrait').onclick = () => { portraitOk = true; checkRotate(); };
window.addEventListener('resize', checkRotate);
window.matchMedia?.('(orientation: portrait)').addEventListener?.('change', checkRotate);
setInterval(checkRotate, 1000);

// 오프라인에서도 열리게 (깃허브 페이지처럼 https 주소일 때만)
if ('serviceWorker' in navigator && location.protocol === 'https:' && !/claude|claudeusercontent/.test(location.hostname)) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
