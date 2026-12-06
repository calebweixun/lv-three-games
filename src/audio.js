let context;
let output;
let resuming;
let muted = false;

// 每個音符依序指定波形、起始與結束頻率、延遲、長度和峰值音量。
const SOUNDS = {
  coin: [
    ['sine', 784, 784, 0, 0.09, 0.16],
    ['triangle', 1175, 1175, 0.07, 0.15, 0.15],
  ],
  heart: [
    ['triangle', 523, 659, 0, 0.15, 0.15],
    ['sine', 784, 1047, 0.09, 0.2, 0.14],
  ],
  turbo: [
    ['sawtooth', 105, 370, 0, 0.3, 0.12],
    ['sine', 330, 880, 0.07, 0.34, 0.15],
  ],
  shield: [
    ['sine', 392, 523, 0, 0.2, 0.12],
    ['sine', 587, 784, 0.06, 0.23, 0.12],
  ],
  shieldBreak: [
    ['triangle', 750, 180, 0, 0.22, 0.17],
    ['square', 360, 85, 0.025, 0.16, 0.08],
  ],
  crash: [
    ['sawtooth', 130, 35, 0, 0.45, 0.22],
    ['triangle', 82, 30, 0.02, 0.4, 0.2],
  ],
  click: [['triangle', 570, 420, 0, 0.055, 0.1]],
};

export function unlockAudio() {
  try {
    if (!context) {
      const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AudioContextClass) return;

      const audioContext = new AudioContextClass();
      const masterGain = audioContext.createGain();
      masterGain.gain.value = muted ? 0 : 1;
      masterGain.connect(audioContext.destination);
      context = audioContext;
      output = masterGain;
    }

    if (context.state !== 'running' && !resuming) {
      resuming = context.resume().catch(() => {}).finally(() => {
        resuming = undefined;
      });
    }
  } catch {
    // 瀏覽器無法建立或啟動音訊環境時，遊戲仍可繼續。
  }
}

function playNotes(notes) {
  if (muted || context.state !== 'running') return;

  const now = context.currentTime;
  for (const [wave, startHz, endHz, delay, length, volume] of notes) {
    const start = now + delay;
    const end = start + length;
    const oscillator = context.createOscillator();
    const envelope = context.createGain();

    // 音量先升後降，避免波形突然開始或截斷時產生雜音。
    oscillator.type = wave;
    oscillator.frequency.setValueAtTime(startHz, start);
    oscillator.frequency.exponentialRampToValueAtTime(endHz, end);
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(volume, start + 0.008);
    envelope.gain.exponentialRampToValueAtTime(0.001, end - 0.005);
    envelope.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(envelope);
    envelope.connect(output);
    oscillator.onended = () => {
      oscillator.disconnect();
      envelope.disconnect();
    };
    oscillator.start(start);
    oscillator.stop(end);
  }
}

export function playSfx(name) {
  if (!output || muted || !Object.hasOwn(SOUNDS, name)) return;

  const notes = SOUNDS[name];
  if (context.state === 'running') {
    playNotes(notes);
  } else if (resuming) {
    // 開始按鈕的點擊音可能在同一次使用者操作內要求播放。
    void resuming.then(() => playNotes(notes));
  }
}

// ---- 亂流雜訊：循環的噪音，低頻轟隆聲加上忽強忽弱的風嘯聲 ----
let storm; // { gain } 建立後重複使用

function createStorm() {
  const length = context.sampleRate * 2;
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  let brown = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    brown = (brown + 0.04 * white) / 1.04; // 積分白噪音得到低沉的轟隆聲
    data[i] = brown * 6 + white * 0.25;
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;

  const master = context.createGain();
  master.gain.value = 0;
  master.connect(output);

  const rumble = context.createBiquadFilter();
  rumble.type = 'lowpass';
  rumble.frequency.value = 420;
  const rumbleGain = context.createGain();
  rumbleGain.gain.value = 0.9;
  source.connect(rumble).connect(rumbleGain).connect(master);

  const wind = context.createBiquadFilter();
  wind.type = 'bandpass';
  wind.frequency.value = 1400;
  wind.Q.value = 0.8;
  const windGain = context.createGain();
  windGain.gain.value = 0.35;
  source.connect(wind).connect(windGain).connect(master);

  // 緩慢的 LFO 讓風聲忽大忽小，像一陣一陣的陣風。
  const lfo = context.createOscillator();
  lfo.frequency.value = 0.7;
  const lfoDepth = context.createGain();
  lfoDepth.gain.value = 0.3;
  lfo.connect(lfoDepth).connect(windGain.gain);
  source.start();
  lfo.start();
  return { master };
}

/** 亂流背景雜訊：level 0～1，0 表示關閉；用平滑漸變避免突然開關。 */
export function setStorm(level) {
  try {
    if (!output || context.state !== 'running') return;
    if (!storm) {
      if (level <= 0) return;
      storm = createStorm();
    }
    const target = muted ? 0 : Math.max(0, Math.min(1, level)) * 0.22;
    storm.master.gain.setTargetAtTime(target, context.currentTime, 0.15);
  } catch {
    // 音訊失敗不影響遊戲。
  }
}

export function setMuted(value) {
  muted = Boolean(value);
  if (output) output.gain.value = muted ? 0 : 1;
}
