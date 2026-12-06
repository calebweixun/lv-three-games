const STORAGE_KEY = 'lv_flight_board';
const LIMIT = 10;

let seedEntries = [];
let savedOnline = [];
let savedLocally = [];
let board = [];
let mode = 'local';

function readLocal() {
  try {
    const entries = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

function entryKey({ name, score, timeSec, date }) {
  return JSON.stringify([name, score, timeSec, date]);
}

function rank(entries) {
  const seen = new Set();
  return entries.filter(entry => {
    if (!entry || typeof entry.name !== 'string' || typeof entry.date !== 'string' ||
        !Number.isFinite(entry.score) || !Number.isFinite(entry.timeSec)) return false;
    // 種子檔可能已收錄本機成績，合併時保留一筆。
    const key = entryKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => b.score - a.score || b.timeSec - a.timeSec || a.date.localeCompare(b.date)).slice(0, LIMIT);
}

export async function loadBoard() {
  if (globalThis.location?.protocol !== 'file:') {
    try {
      const response = await fetch('./leaderboard.json', { signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        const entries = await response.json();
        if (Array.isArray(entries)) seedEntries = entries;
      }
    } catch {
      // 網路失敗時沿用已讀取的種子資料與本機成績。
    }
  }
  board = rank([...seedEntries, ...savedOnline, ...readLocal(), ...savedLocally]);
  return board;
}

export async function saveScore(name, score, timeSec) {
  const entry = {
    name: Array.from(name.trim()).slice(0, 12).join('') || '匿名',
    score,
    timeSec,
    date: new Date().toISOString(),
  };

  let savedToServer = false;
  if (globalThis.location?.protocol !== 'file:') {
    try {
      const response = await fetch('/api/leaderboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
        signal: AbortSignal.timeout(3000),
      });
      savedToServer = response.ok;
    } catch {
      // 伺服器不可用時改用本機。
    }
  }

  mode = savedToServer ? 'server' : 'local';
  if (savedToServer) {
    savedOnline = rank([entry, ...savedOnline]);
  } else {
    savedLocally = rank([entry, ...readLocal(), ...savedLocally]);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(savedLocally));
    } catch {
      // 儲存空間遭拒時，成績仍可在本次遊戲中顯示與下載。
    }
  }

  const entries = await loadBoard();
  const key = entryKey(entry);
  return { entries, index: entries.findIndex(item => entryKey(item) === key) };
}

export function downloadJson() {
  const data = new Blob([JSON.stringify(board, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'leaderboard.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function storageMode() {
  return mode;
}
