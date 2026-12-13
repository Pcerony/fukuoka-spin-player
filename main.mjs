import { makePlayer } from './player.mjs?v=20261213-4';
import { list, loadBytes } from './cloud.mjs?v=20261213-4';
import { PACK_SIZE, preparePack } from './offline.mjs?v=20261213-4';
import { makeStabilizer, makeSpinDetector, parseSpinOptions, rotationMagnitude } from './motion.mjs?v=20261213-4';

const deck = document.querySelector('.player');
const button = document.querySelector('.enable');
const status = document.querySelector('[role="status"]');
const setup = document.querySelector('.setup');
const disc = document.querySelector('.stabilized');
const progress = document.querySelector('.progress');
const announcement = document.querySelector('.announcement');
const stabilizer = makeStabilizer();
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
let context, startedAt, frame;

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

function state(value, entry) {
  lastActivity = Date.now();
  deck.dataset.state = value;
  announcement.toggleAttribute('data-error', value === 'error' || value === 'empty');
  if (frame) cancelAnimationFrame(frame);
  if (value === 'error' || value === 'empty') {
    bilingual(announcement, 'もう一度スマホを回してください', 'Spin again');
    if (audioNeedsResume() && !idleDialog.open) idleDialog.showModal();
    return;
  }
  if (!entry) {
    bilingual(announcement, 'スマホを回してください', 'Spin the phone');
    return;
  }
  const theme = themes[entry.categoryCode] ?? 'テーマ未設定';
  const date = Date.parse(entry.createdAt);
  document.querySelector('.theme').textContent = theme;
  document.querySelector('.date').textContent = Number.isFinite(date) ? japanDate.format(date) : '';
  announcement.textContent = '再生中 ' + theme;
}

const audioNeedsResume = () => ['suspended', 'interrupted'].includes(context.state);
const player = makePlayer({
  list: async () => pack.entries,
  load: async entry => {
    if (audioNeedsResume()) await context.resume();
    return context.decodeAudioData(await pack.load(entry));
  },
  start(buffer, finish) {
    if (context.state !== 'running') throw Error('Audio suspended');
    const source = context.createBufferSource();
    startedAt = context.currentTime;
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => { source.disconnect(); finish(); };
    source.start();
    function draw() {
      const fraction = Math.min(1, (context.currentTime - startedAt) / buffer.duration);
      progress.setAttribute('stroke-dashoffset', String(1 - fraction));
      if (fraction < 1) frame = requestAnimationFrame(draw);
    }
    draw();
    return () => { source.onended = null; source.stop(); source.disconnect(); };
  },
  state,
});

function renderAngle(angle) {
  disc.setAttribute('transform', 'rotate(' + angle + ' 500 500)');
}

function sampleOrientation({alpha}) {
  if (document.hidden || idleDialog.open) return;
  renderAngle(stabilizer.orient(alpha, performance.now()));
}

function sampleMotion({rotationRate}) {
  if (document.hidden || idleDialog.open) return;
  const now = performance.now();
  const angle = stabilizer.motion(rotationRate, now);
  renderAngle(angle);
  if (spin(rotationRate)) {
    spinCount++;
    lastActivity = Date.now();
    void holdScreen();
    void player.tap();
  }
  if (debug) {
    const magnitude = rotationMagnitude(rotationRate);
    debug.textContent = `${magnitude === null ? '—' : Math.round(magnitude)} °/s · ${spinCount} triggers · ${stabilizer.source(now)} ${Math.round(angle % 360)}°`;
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
  if (pack && audioNeedsResume()) {
    void context.resume().catch(() => {
      if (!document.hidden && !idleDialog.open) idleDialog.showModal();
    });
  }
}

function checkIdle() {
  if (!pack || idleDialog.open || document.hidden || !audioNeedsResume()) return;
  if (['playing', 'loading'].includes(deck.dataset.state) || Date.now() - lastActivity < IDLE_MS) return;
  stabilizer.reset();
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
  stabilizer.reset();
  spin(null);
  if (document.hidden) return;
  resumeAudio();
  void holdScreen();
  checkIdle();
});

setup.addEventListener('cancel', event => event.preventDefault());
let firstTap;
document.querySelector('.map-link').addEventListener('click', event => {
  // Keyboard and assistive technology send a single activation with detail 0.
  const now = performance.now();
  if (event.detail === 0 || (firstTap && now - firstTap.time <= 400 &&
      Math.hypot(event.clientX - firstTap.x, event.clientY - firstTap.y) <= 36)) {
    firstTap = undefined;
    location.assign('https://voice.heisei.space/#/map');
    return;
  }
  firstTap = {time: now, x: event.clientX, y: event.clientY};
});

const expand = document.querySelector('.fullscreen');
const guide = document.querySelector('.guide');
function syncScreen() {
  const active = Boolean(document.fullscreenElement);
  expand.hidden = !active && (navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches);
  expand.title = active ? '全画面を終了' : '全画面';
  expand.setAttribute('aria-label', expand.title);
  expand.setAttribute('aria-pressed', String(active));
  void holdScreen();
}
expand.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.fullscreenEnabled) await document.documentElement.requestFullscreen();
    else guide.showModal();
  } catch {
    if (!document.fullscreenElement) guide.showModal();
  }
});
document.addEventListener('fullscreenchange', syncScreen);
syncScreen();
for (const axis of ['x', 'y']) {
  const offset = Number(params.get(axis));
  if (offset && Math.abs(offset) <= 80) deck.style.setProperty('--' + axis, offset + 'px');
}
setup.showModal();
if (!window.isSecureContext) {
  button.hidden = true;
  bilingual(status, 'モーションを使うには HTTPS で開いてください。', 'Open this page over HTTPS to use motion.');
} else {

  if (debug) debug.hidden = false;
}

button.addEventListener('click', async () => {
  status.textContent = '準備中';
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
    window.addEventListener('deviceorientation', sampleOrientation);
    window.addEventListener('devicemotion', sampleMotion);
    setup.close();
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
