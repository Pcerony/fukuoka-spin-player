import { makePlayer } from './player.mjs?v=20261213-1';
import { list, loadBytes } from './cloud.mjs?v=20261213-1';
import { PACK_SIZE, preparePack } from './offline.mjs?v=20261213-1';
import { makeSpinDetector, parseSpinOptions, rotationMagnitude } from './motion.mjs?v=20261213-1';

const deck = document.querySelector('.player');
const button = document.querySelector('.enable');
const status = document.querySelector('[role="status"]');
const fullscreen = document.querySelector('.fullscreen');
const track = document.querySelector('.track');
const pause = document.querySelector('.pause');
const idleDialog = document.querySelector('.idle-dialog');
const activate = document.querySelector('.activate');
const params = new URLSearchParams(location.search);
const spin = makeSpinDetector(parseSpinOptions(params));
const debug = params.get('debug') === '1' ? document.querySelector('.motion-debug') : null;
const IDLE_MS = 120000;
const MOTION_TIMEOUT_MS = 3000;
const motionDenied = Error('Motion permission denied');
const motionUnavailable = Error('Motion sensor unavailable');
const themes = {A: '食べ物', B: '旅行', C: '出会い', D: 'その他の思い出'};
const japanDate = new Intl.DateTimeFormat('ja-JP', {timeZone: 'Asia/Tokyo'});
const scope = new URL('./', location.href).href;
let lastActivity = Date.now(), spinCount = 0;
let pack, wakeLock, wakePending, keepAwake = false;
let context, actualDuration, contextTransition;

async function holdScreen() {
  if (!keepAwake || wakePending || !navigator.wakeLock || document.hidden || (wakeLock && !wakeLock.released)) return;
  wakePending = true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    if (!keepAwake) await wakeLock.release();
  } catch {
    // The OS can deny a wake lock without affecting playback.
  } finally {
    wakePending = false;
  }
}

if (document.fullscreenEnabled) {
  fullscreen.hidden = false;
  document.addEventListener('fullscreenchange', () => {
    const expanded = Boolean(document.fullscreenElement);
    fullscreen.setAttribute('aria-pressed', String(expanded));
    fullscreen.title = expanded ? '全画面を終了' : '全画面';
    void holdScreen();
  });
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      fullscreen.title = '全画面に切り替えられませんでした';
    }
  });
}

async function setupOffline() {
  await navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'});
  await withTimeout(15000, () => navigator.serviceWorker.ready);
  const cache = await caches.open('fukuoka-spin-audio-v1:' + scope);
  return preparePack(cache, scope, {
    list: () => withTimeout(20000, list),
    load: entry => withTimeout(12000, signal => loadBytes(entry, signal)),
    progress: count => { status.textContent = `ダウンロード中 ${count}/${PACK_SIZE}`; },
  });
}

async function withTimeout(ms, work) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(Error('Offline setup timed out'));
        }, ms);
      }),
      work(controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function bilingual(element, jaText, enText) {
  const ja = document.createElement('span');
  ja.lang = 'ja';
  ja.textContent = jaText;
  const en = document.createElement('span');
  en.lang = 'en';
  en.textContent = enText;
  element.replaceChildren(ja, document.createElement('br'), en);
}

function spinPrompt() {
  bilingual(status, 'スマホを回してください', 'Spin the phone');
}

const labels = {
  loading: '読み込み中', playing: '再生中', empty: '再生できる録音がありません',
};
function state(value, entry) {
  if (value !== deck.dataset.state) lastActivity = Date.now();
  deck.dataset.state = value;
  track.hidden = value !== 'playing' && value !== 'paused';
  status.toggleAttribute('data-transport', value === 'playing');
  if (value === 'ready' || value === 'paused') {
    spinPrompt();
  } else if (value === 'error') {
    bilingual(status, '再生できませんでした。もう一度スマホを回してください。', 'Playback failed. Spin the phone again.');
  } else {
    status.textContent = labels[value];
  }
  if (entry) {
    const date = Date.parse(entry.createdAt);
    const seconds = Math.round(entry.durationSeconds ?? actualDuration);
    track.querySelector('.theme').textContent = themes[entry.categoryCode] ?? 'テーマ未設定';
    track.querySelector('.date').textContent = Number.isFinite(date) ? japanDate.format(date) : '日付不明';
    track.querySelector('.duration').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  pause.title = value === 'paused' ? '再開' : '一時停止';
  pause.setAttribute('aria-label', pause.title);
}

const audioNeedsResume = () => ['suspended', 'interrupted'].includes(context.state);
const player = makePlayer({
  list: async () => pack.entries,
  load: async entry => {
    await contextTransition;
    if (audioNeedsResume()) await context.resume();
    return context.decodeAudioData(await pack.load(entry));
  },
  start(buffer, finish) {
    if (context.state !== 'running') throw Error('Audio suspended');
    const source = context.createBufferSource();
    actualDuration = buffer.duration;
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => { source.disconnect(); finish(); };
    source.start();
    return () => { source.onended = null; source.stop(); source.disconnect(); };
  },
  state,
});

pause.addEventListener('click', async () => {
  const current = deck.dataset.state;
  if (current !== 'paused' && current !== 'playing') return;
  pause.disabled = true;
  try {
    contextTransition = (current === 'paused' ? context.resume() : context.suspend()).catch(() => false);
    if (await contextTransition === false) return;
    if (deck.dataset.state === current) state(current === 'paused' ? 'playing' : 'paused');
  } finally {
    pause.disabled = false;
  }
});

function sampleMotion({rotationRate}) {
  if (document.hidden || idleDialog.open) return;
  if (spin(rotationRate)) {
    spinCount++;
    lastActivity = Date.now();
    void holdScreen();
    void player.tap();
  }
  if (debug) {
    const magnitude = rotationMagnitude(rotationRate);
    debug.textContent = `${magnitude === null ? '—' : Math.round(magnitude)} °/s · ${spinCount} triggers`;
  }
}

async function requestMotionPermissions() {
  try {
    const results = await Promise.all([window.DeviceMotionEvent, window.DeviceOrientationEvent].map(async api =>
      typeof api?.requestPermission === 'function' ? api.requestPermission() : 'granted',
    ));
    if (results.every(result => result === 'granted')) return;
  } catch {}
  throw motionDenied;
}

function waitForMotion() {
  return new Promise((resolve, reject) => {
    function sample({rotationRate}) {
      if (rotationMagnitude(rotationRate) === null) return;
      clearTimeout(timer);
      window.removeEventListener('devicemotion', sample);
      resolve();
    }
    const timer = setTimeout(() => {
      window.removeEventListener('devicemotion', sample);
      reject(motionUnavailable);
    }, MOTION_TIMEOUT_MS);
    window.addEventListener('devicemotion', sample);
  });
}

async function unlockAudio() {
  context ??= new AudioContext({latencyHint: 'playback'});
  const resumed = context.resume();
  const silent = context.createBufferSource();
  silent.buffer = context.createBuffer(1, Math.ceil(context.sampleRate * 0.02), context.sampleRate);
  silent.connect(context.destination);
  silent.onended = () => silent.disconnect();
  silent.start();
  await resumed;
}

function resumeAudio() {
  if (pack && deck.dataset.state !== 'paused' && audioNeedsResume()) {
    void context.resume().catch(() => {});
  }
}

function checkIdle() {
  if (!pack || idleDialog.open || document.hidden) return;
  if (['playing', 'loading'].includes(deck.dataset.state) || Date.now() - lastActivity < IDLE_MS) return;
  spin(null);
  idleDialog.showModal();
}

function activateFromIdle() {
  lastActivity = Date.now();
  idleDialog.close();
  resumeAudio();
}

activate.addEventListener('click', activateFromIdle);
idleDialog.addEventListener('click', event => {
  if (event.target === idleDialog) activateFromIdle();
});
idleDialog.addEventListener('cancel', event => event.preventDefault());
document.addEventListener('pointerdown', () => { lastActivity = Date.now(); });
document.addEventListener('visibilitychange', () => {
  spin(null);
  if (document.hidden) return;
  resumeAudio();
  void holdScreen();
  checkIdle();
});

if (!window.isSecureContext) {
  button.hidden = true;
  bilingual(status, 'モーションを使うには HTTPS で開いてください。', 'Open this page over HTTPS to use motion.');
} else {
  spinPrompt();
  if (debug) debug.hidden = false;
}

button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    // Both permission requests and the audio unlock must begin inside the click.
    await Promise.all([unlockAudio(), requestMotionPermissions()]);
    await waitForMotion();
  } catch (error) {
    if (error === motionDenied) {
      bilingual(status, 'モーションが許可されていません。許可して再試行してください。',
        'Motion permission denied. Allow access and try again.');
    } else if (error === motionUnavailable) {
      bilingual(status, 'モーションを検出できません。対応するスマートフォンで開いてください。',
        'No motion detected. Open this page on a supported phone.');
    } else {
      bilingual(status, '音声を開始できませんでした。再試行してください。', 'Could not start audio. Try again.');
    }
    button.disabled = false;
    return;
  }
  try {
    keepAwake = true;
    void holdScreen();
    status.textContent = 'オフライン再生を準備中';
    pack = await setupOffline();
    navigator.storage?.persist?.().catch(() => {});
    button.hidden = true;
    void holdScreen();
    window.addEventListener('devicemotion', sampleMotion);
    setInterval(checkIdle, 1000);
    state('ready');
  } catch {
    keepAwake = false;
    if (wakeLock && !wakeLock.released) void wakeLock.release().catch(() => {});
    bilingual(status, '準備できませんでした。接続を確認して再試行してください。',
      'Setup failed. Check your connection and try again.');
  } finally {
    button.disabled = false;
  }
});
