const WS_LABELS = {
  connected: '已連線',
  connecting: '連線中',
  disconnected: '未連線',
};

const DIFFICULTY_KEY = 'lv_difficulty';

const numberFormat = new Intl.NumberFormat('zh-TW');
const formatScore = score => numberFormat.format(Math.floor(score));
const formatTime = seconds => seconds.toFixed(1);

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

export function createUI() {
  const byId = id => document.getElementById(id);
  const screens = { menu: byId('menu'), play: byId('hud'), gameover: byId('gameover') };
  const canvas = byId('game');
  const pauseScreen = byId('pause');
  const pauseButton = byId('pause-btn');
  const resumeButton = byId('resume');
  const pauseMenuButton = byId('pause-menu');
  const toast = byId('toast');
  let toastTimer;
  const start = byId('start');
  const toMenu = byId('to-menu');
  const download = byId('download');
  const resultTitle = byId('result-title');
  const hudScore = byId('hud-score');
  const hudTime = byId('hud-time');
  const hudSpeed = byId('hud-speed');
  const hudLevel = byId('hud-level');
  const hudHealth = byId('hud-health');
  const hudHearts = byId('hud-hearts');
  const turboCard = byId('turbo');
  const turboBar = byId('turbo-bar');
  const turboTime = byId('turbo-time');
  const shieldCard = byId('shield');
  const wsPanel = byId('ws-panel');
  const wsStatus = byId('ws-status');
  const wsAxes = { pitch: byId('ws-pitch'), yaw: byId('ws-yaw'), roll: byId('ws-roll') };
  const finalScore = byId('final-score');
  const finalTime = byId('final-time');
  const finalDifficulty = byId('final-difficulty');
  const finalLevel = byId('final-level');
  const saveForm = byId('save-form');
  const pilotName = byId('pilot-name');
  const boardRows = byId('board-rows');
  const difficultyRadios = Array.from(document.querySelectorAll('input[name="difficulty"]'));
  const difficultyLabels = new Map(difficultyRadios.map(radio => [radio.value, radio.labels[0].textContent.trim()]));
  let difficulty = 'normal';
  let shownHp;
  let shownMaxHp;
  const focusTargets = { menu: start, play: canvas, gameover: resultTitle };
  let currentScreen = 'menu';

  const coarsePointer = window.matchMedia('(pointer: coarse)');
  const anyCoarsePointer = window.matchMedia('(any-pointer: coarse)');
  const anyFinePointer = window.matchMedia('(any-pointer: fine)');
  const touchHint = byId('touch-hint');
  const desktopHints = byId('desktop-hints');
  const sensorHint = byId('sensor-hint');
  const controlHints = byId('control-hints');

  function updateControlHints() {
    // 混合裝置可同時符合兩種 any-pointer 查詢，與主要指標無關。
    const hasTouch = coarsePointer.matches || anyCoarsePointer.matches;
    const showDesktop = !coarsePointer.matches || anyFinePointer.matches;
    touchHint.hidden = !hasTouch;
    desktopHints.hidden = !showDesktop;
    controlHints.classList.toggle('compact', hasTouch && showDesktop);
  }

  for (const query of [coarsePointer, anyCoarsePointer, anyFinePointer]) {
    query.addEventListener('change', updateControlHints);
  }
  updateControlHints();

  function applyDifficulty(key) {
    difficulty = key;
    for (const radio of difficultyRadios) radio.checked = radio.value === key;
  }

  try {
    const saved = localStorage.getItem(DIFFICULTY_KEY);
    if (difficultyLabels.has(saved)) difficulty = saved;
  } catch { /* 忽略 */ }
  applyDifficulty(difficulty);

  function setDifficulty(key) {
    if (!difficultyLabels.has(key)) return;
    applyDifficulty(key);
    try { localStorage.setItem(DIFFICULTY_KEY, key); } catch { /* 忽略 */ }
  }

  for (const radio of difficultyRadios) {
    radio.addEventListener('change', () => {
      if (radio.checked) setDifficulty(radio.value);
    });
  }

  function updateHearts(hp, maxHp) {
    if (hp === shownHp && maxHp === shownMaxHp) return;
    if (maxHp !== shownMaxHp) {
      hudHearts.replaceChildren(...Array.from({ length: maxHp }, () => document.createElement('span')));
    }
    for (let index = 0; index < maxHp; index++) {
      const heart = hudHearts.children[index];
      const empty = index >= hp;
      setText(heart, empty ? '♡' : '♥');
      heart.classList.toggle('heart-empty', empty);
      heart.classList.toggle('heart-lost', maxHp === shownMaxHp && empty && index < shownHp);
    }
    setText(hudHealth, `${hp} / ${maxHp}`);
    shownHp = hp;
    shownMaxHp = maxHp;
  }

  // 開始按鈕按下時嘗試全螢幕（僅觸控裝置；不支援或被拒就忽略）
  function tryFullscreen() {
    try {
      if (!coarsePointer.matches || document.fullscreenElement) return;
      const request = document.documentElement.requestFullscreen?.();
      if (request?.catch) request.catch(() => {});
    } catch { /* 忽略 */ }
  }

  return {
    showScreen(screen) {
      if (screen === currentScreen) return;
      screens[currentScreen].hidden = true;
      screens[screen].hidden = false;
      currentScreen = screen;
      wsPanel.hidden = screen === 'gameover';
      screens[screen].scrollTop = 0;
      focusTargets[screen].focus({ preventScroll: true });
    },
    updateHud({ score, speed, timeSec, turbo, shield, hp, maxHp, level }) {
      setText(hudScore, formatScore(score));
      setText(hudSpeed, String(speed));
      setText(hudTime, formatTime(timeSec));
      setText(hudLevel, `LV ${level}`);
      updateHearts(hp, maxHp);
      turboCard.hidden = !turbo;
      shieldCard.hidden = !shield;
      if (turbo) {
        turboBar.max = turbo.total;
        turboBar.value = turbo.remaining;
        setText(turboTime, `${formatTime(turbo.remaining)} 秒`);
      }
    },
    setWsStatus(state, raw) {
      if (wsPanel.dataset.state !== state) wsPanel.dataset.state = state;
      if (sensorHint.dataset.state !== state) sensorHint.dataset.state = state;
      setText(wsStatus, WS_LABELS[state]);
      for (const [axis, reading] of Object.entries(wsAxes)) {
        const value = raw?.[axis];
        if (value === undefined) {
          setText(reading, '—');
        } else {
          const degrees = Math.abs(value) >= 1000 ? value.toExponential(1) : value.toFixed(1);
          setText(reading, `${degrees}°`);
        }
      }
    },
    showGameOver({ score, timeSec, difficulty, level }) {
      setText(finalScore, formatScore(score));
      setText(finalTime, formatTime(timeSec));
      setText(finalDifficulty, difficultyLabels.get(difficulty));
      setText(finalLevel, `LV ${level}`);
      pilotName.value = '';
    },
    renderLeaderboard(entries, highlightIndex = -1) {
      if (!entries.length) {
        boardRows.replaceChildren();
        const cell = boardRows.insertRow().insertCell();
        cell.colSpan = 3;
        cell.className = 'empty-board';
        cell.textContent = '尚無成績';
        return;
      }

      const rows = entries.slice(0, 10).map(({ name, score }, index) => {
        const row = document.createElement('tr');
        if (index === highlightIndex) {
          row.classList.add('highlight');
          row.setAttribute('aria-current', 'true');
        }
        row.insertCell().textContent = String(index + 1);
        row.insertCell().textContent = name;
        row.insertCell().textContent = formatScore(score);
        return row;
      });
      boardRows.replaceChildren(...rows);
    },
    onStart: callback => start.addEventListener('click', () => {
      tryFullscreen(); // 需在使用者手勢內同步呼叫
      callback();
    }),
    getDifficulty: () => difficulty,
    setDifficulty,
    onDifficulty(callback) {
      for (const radio of difficultyRadios) {
        radio.addEventListener('change', () => {
          if (radio.checked) callback(radio.value);
        });
      }
    },
    showPause(visible) {
      pauseScreen.hidden = !visible;
      if (visible) resumeButton.focus({ preventScroll: true });
      else if (currentScreen === 'play') canvas.focus({ preventScroll: true });
    },
    /** Esc、P 鍵或畫面上的暫停鈕：切換暫停。 */
    onPause(callback) {
      window.addEventListener('keydown', event => {
        if ((event.code !== 'Escape' && event.code !== 'KeyP') || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
        callback();
      });
      pauseButton.addEventListener('click', () => callback());
    },
    /** 分頁被切到背景時通知（自動暫停用）。 */
    onHide(callback) {
      document.addEventListener('visibilitychange', () => { if (document.hidden) callback(); });
    },
    onResume: callback => resumeButton.addEventListener('click', () => callback()),
    onPauseToMenu: callback => pauseMenuButton.addEventListener('click', () => callback()),
    /** 畫面上方的短暫提示。 */
    showToast(text, ms = 1800) {
      toast.textContent = text;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.hidden = true; }, ms);
    },
    onBackToMenu: callback => toMenu.addEventListener('click', () => callback()),
    onSave(callback) {
      saveForm.addEventListener('submit', event => {
        event.preventDefault();
        // 以 Unicode 字元計數，避免截斷代理字元組。
        const name = Array.from(pilotName.value.trim()).slice(0, 12).join('') || '匿名';
        pilotName.value = name;
        callback(name);
      });
    },
    onDownload: callback => download.addEventListener('click', () => callback()),
  };
}
