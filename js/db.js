// IndexedDB 저장소: 곡(음악/사진), 채보, 기록
const DB_NAME = 'pokerhythm';
const DB_VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('charts')) db.createObjectStore('charts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('scores')) db.createObjectStore('scores', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// 메모리 대체 저장소 (IndexedDB를 못 쓰는 환경)
const mem = { songs: new Map(), charts: new Map(), scores: new Map() };
let useMem = false;
export async function initDB() {
  try { await open(); } catch (e) { useMem = true; console.warn('IndexedDB 사용 불가, 메모리에만 저장', e); }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  return !useMem;
}

export async function put(store, value) {
  if (useMem) { mem[store].set(value.id, value); return; }
  return tx(store, 'readwrite', s => s.put(value));
}
export async function get(store, id) {
  if (useMem) return mem[store].get(id);
  return tx(store, 'readonly', s => s.get(id));
}
export async function del(store, id) {
  if (useMem) { mem[store].delete(id); return; }
  return tx(store, 'readwrite', s => s.delete(id));
}
export async function all(store) {
  if (useMem) return [...mem[store].values()];
  return tx(store, 'readonly', s => s.getAll());
}

export const chartId = (songId, diff) => `${songId}::${diff}`;

export async function deleteSong(songId) {
  await del('songs', songId);
  for (const d of ['easy', 'normal', 'hard', 'expert', 'master']) {
    await del('charts', chartId(songId, d));
    await del('scores', chartId(songId, d));
  }
}
