// 계정 저장: Claude 게임 페이지로 열었을 때, 로그인한 Claude 계정에 진행 정보를 저장해서
// Claude 앱 안이든 크롬이든 같은 기록이 이어지게 해요.
// GitHub Pages나 play.html처럼 Claude 밖에서 열면 아무 일도 하지 않아요 (그 브라우저에만 저장).
//
// 저장 위치: 계정마다 따로인 칸 (data/users/<내 id>/...) 이라 다른 사람은 볼 수 없어요.
// 칸마다 문서 하나: settings, songs, scores, history, partners, team, wallet, daily
// 목록 칸: charts (직접 편집한 채보, 하나에 문서 하나), sprites (직접 넣은 파트너 도트, 하나에 문서 하나)
//
// 맞추는 방법
// - 마지막으로 맞춘 뒤 이 기기에서만 바뀌었으면 계정에 올리고, 계정에서만 바뀌었으면 받아요.
// - 둘 다 바뀌었으면 기록(점수, 플레이 기록, 채보, 파트너)은 합치고, 나머지는 칸마다 정한 방법으로 골라요.

import { hashString } from './util.js';

const STATE_KEY = 'pokerhythm-cloud';
const json = (v) => JSON.stringify(v ?? null);
const hashOf = (v) => { const s = json(v); return hashString(s).toString(36) + '.' + s.length; };
const clean = (v) => JSON.parse(json(v));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, j) => setTimeout(() => j({ code: 'timeout' }), ms))]);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function loadState() { try { return JSON.parse(localStorage.getItem(STATE_KEY) || '{}') || {}; } catch (e) { return {}; } }
function saveState(s) { try { localStorage.setItem(STATE_KEY, JSON.stringify(s)); } catch (e) {} }

/**
 * sections: { name: { get(), set(data), merge?(local, remote, info), resolve?(local, remote, info) } }
 * lists:    { name: { get() -> {id: item}, set(id, item), newer?(a, b) -> true if a is newer } }
 * hooks: { isBusy(), onApplied(names), onStatus(status) }
 */
export function createCloud({ sections, lists, isBusy = () => false, onApplied = () => {}, onStatus = () => {} }) {
  let db = null, uid = null, base = null, state = loadState(), lock = null, timer = null, firstDone = false;
  const status = { on: false, last: 0, error: '', first: false, pulled: false };
  const emit = () => { try { onStatus({ ...status }); } catch (e) {} };

  async function connect() {
    // Claude 게임 페이지가 아니면 window.claude가 없어요
    for (let i = 0; i < 20 && !window.claude?.use; i++) await sleep(250);
    if (!window.claude?.use) return false;
    try {
      const [d, u] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
      if (!d || !u) return false;
      const id = await u.id();
      if (!id) return false;
      db = d; uid = id; base = `data/users/${uid}`;
    } catch (e) { return false; }
    // 다른 계정으로 열었으면 맞춘 기록을 처음부터
    if (state.uid !== uid) { state = { uid, sec: {}, list: {} }; saveState(state); }
    state.sec = state.sec || {}; state.list = state.list || {};
    status.on = true; emit();
    return true;
  }

  async function syncSection(name, sec) {
    const ref = db.doc(`${base}/${name}`);
    const snap = await withTimeout(ref.get(), 10000);
    // 확인 안 된 사본(fromCache)이면 이번에는 건너뛰어요: 비어 보여도 실제로는 있을 수 있어요
    if (snap.metadata?.fromCache) return false;
    const remote = snap.exists ? snap.data() : null;
    const st = state.sec[name] || {};
    const first = st.h == null;
    const local = clean(sec.get());
    const lh = hashOf(local);
    const localDirty = st.h !== lh;
    const rdata = remote ? remote.data : undefined;
    const rh = remote ? hashOf(rdata) : null;
    const remoteChanged = !!remote && rh !== st.rh;
    const info = { first, localDirty, remoteChanged };
    let result = local, apply = false, push = false;
    if (!remote) push = true;
    else if (sec.merge) {
      result = clean(sec.merge(local, clean(rdata), info));
      const h2 = hashOf(result);
      apply = h2 !== lh; push = h2 !== rh;
    } else if (remoteChanged && !localDirty) { result = clean(rdata); apply = true; }
    else if (remoteChanged && localDirty) {
      result = clean(sec.resolve ? sec.resolve(local, clean(rdata), info) : rdata);
      const h2 = hashOf(result);
      apply = h2 !== lh; push = h2 !== rh;
    } else if (localDirty) push = true;
    if (apply) { await sec.set(result); }
    if (push) await ref.set({ t: Date.now(), data: result });
    // 받은 뒤 이 기기에서 읽은 모양으로 다시 재요 (기본값이 채워지는 칸이 있어서)
    state.sec[name] = { h: hashOf(clean(sec.get())), rh: push ? hashOf(result) : rh };
    if (apply && remote) status.pulled = true;
    return apply;
  }

  async function syncList(name, li) {
    const col = db.doc(`${base}/${name}`).collection('items');
    const snap = await withTimeout(col.get(), 15000);
    if (snap.metadata?.fromCache) return false;
    const remote = {};
    for (const d of snap.docs) { const v = d.data(); if (v && v.item) remote[v.id || d.id] = v.item; }
    const local = li.get();
    let applied = false;
    const newer = li.newer || (() => false);
    for (const [id, item] of Object.entries(remote)) {
      if (!local[id] || newer(item, local[id])) { await li.set(id, clean(item)); applied = true; }
    }
    for (const [id, item] of Object.entries(local)) {
      if (!remote[id] || newer(item, remote[id])) {
        const body = clean({ id, item });
        if (json(body).length > 240000) continue; // 너무 큰 것은 이 기기에만
        await col.doc(docId(id)).set(body);
      }
    }
    state.list[name] = hashOf(Object.keys(li.get()).sort().map(k => [k, hashOf(li.get()[k])]));
    if (applied) status.pulled = true;
    return applied;
  }
  // 문서 이름에 쓸 수 없는 글자는 바꿔요 (진짜 id는 안에 넣어 둬요)
  const docId = (id) => String(id).replace(/[^A-Za-z0-9_\-.~:@+]/g, '_').slice(0, 180) || '_';

  function dirty() {
    if (!db) return false;
    for (const [name, sec] of Object.entries(sections)) { if ((state.sec[name] || {}).h !== hashOf(clean(sec.get()))) return true; }
    for (const [name, li] of Object.entries(lists)) {
      const cur = li.get();
      if (state.list[name] !== hashOf(Object.keys(cur).sort().map(k => [k, hashOf(cur[k])]))) return true;
    }
    return false;
  }

  async function sync(reason = '') {
    if (!db) return;
    if (lock) return lock;
    lock = (async () => {
      const changed = [];
      status.pulled = false;
      try {
        // 목록(그림, 채보)을 먼저: 파트너 칸이 도트 그림을 찾을 수 있게
        for (const [name, li] of Object.entries(lists)) { if (await syncList(name, li)) changed.push(name); }
        for (const [name, sec] of Object.entries(sections)) { if (await syncSection(name, sec)) changed.push(name); }
        saveState(state);
        status.last = Date.now(); status.error = '';
        if (!firstDone) { firstDone = true; status.first = true; }
        else status.first = false;
      } catch (e) {
        status.error = e?.code === 'quota_exceeded' ? '계정 저장 공간이 꽉 찼어요' : e?.code === 'timeout' ? '계정 저장에 연결하지 못했어요' : '계정에 저장하지 못했어요';
        if (e?.code === 'revoked' || e?.code === 'not_granted') { db = null; status.on = false; }
      }
      if (changed.length) { try { onApplied(changed); } catch (e) {} }
      emit();
    })();
    try { await lock; } finally { lock = null; }
  }

  async function start() {
    if (!(await connect())) { emit(); return false; }
    await sync('start');
    // 바뀐 것이 있으면 조금 있다가 올려요. 게임 중에는 기다려요.
    timer = setInterval(() => { if (!isBusy() && dirty()) sync('dirty'); }, 8000);
    // 다른 기기나 브라우저에서 하고 돌아왔을 때 받아요
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !isBusy()) sync('visible');
      else if (document.visibilityState === 'hidden' && dirty()) sync('hidden');
    });
    return true;
  }

  return { start, sync, get status() { return { ...status }; }, now: () => { if (db && !isBusy()) return sync('now'); } };
}
