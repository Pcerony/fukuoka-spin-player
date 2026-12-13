import assert from 'node:assert/strict';
import test from 'node:test';

class Element extends EventTarget {
  children = new Map();
  dataset = {};
  textContent = '';
  querySelector(selector) {
    if (!this.children.has(selector)) this.children.set(selector, new Element());
    return this.children.get(selector);
  }
  emit(type, props) { this.dispatchEvent(Object.assign(new Event(type), props)); }
  setAttribute() {}
  toggleAttribute() {}
  replaceChildren(...children) { this.textContent = children.map(child => child.textContent).join(' '); }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

const settle = () => new Promise(resolve => setImmediate(resolve));
let run = 0;
async function app(t, {denied = false, permissionApi = true, storage = new Map(), offline = false} = {}) {
  const window = new Element();
  const document = new Element();
  const location = new URL('https://example.com/?debug=1');
  const calls = [];
  const entries = Array.from({length: 18}, (_, id) => ({id: String(id), token: id}));
  let gesture = false, time = 0, context, source, idle, motionTimeout;
  document.createElement = () => new Element();
  document.querySelector('.player').dataset.state = 'off';
  window.isSecureContext = true;
  if (permissionApi) {
    for (const type of ['Motion', 'Orientation']) {
      window['Device' + type + 'Event'] = {async requestPermission() {
        assert.equal(gesture, true);
        calls.push(type);
        return denied ? 'denied' : 'granted';
      }};
    }
  }
  class Audio {
    constructor() { context = this; }
    state = 'suspended';
    sampleRate = 44100;
    async resume() { this.state = 'running'; calls.push(gesture ? 'gesture resume' : 'resume'); }
    createBuffer() {
      assert.equal(gesture, true);
      return {silent: true};
    }
    createBufferSource() {
      return {
        connect() {}, disconnect() {},
        start() {
          calls.push(this.buffer.silent ? 'silent' : 'play ' + this.buffer.id);
          if (!this.buffer.silent) source = this;
        },
        stop() { calls.push('stop'); },
      };
    }
    async decodeAudioData(bytes) { return {id: new Uint8Array(bytes)[0], duration: 3}; }
  }
  const setTimer = globalThis.setTimeout;
  const globals = {
    window, document, location, AudioContext: Audio,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    navigator: {
      serviceWorker: {register: async () => calls.push('register'), ready: Promise.resolve()},
      wakeLock: {request: async type => {
        assert.equal(type, 'screen');
        calls.push('wake lock');
        return {released: false};
      }},
    },
    caches: {open: async name => {
      if (!storage.has(name)) storage.set(name, new Map());
      const cache = storage.get(name);
      return {
        match: async key => cache.get(key)?.clone(),
        put: async (key, value) => cache.set(key, value),
      };
    }},
    fetch: async (url, {body}) => {
      calls.push('fetch');
      if (offline) throw Error('Offline');
      if (url.includes('public-map?')) return Response.json({items: entries, nextCursor: null});
      if (url.includes('public-playback-url')) return Response.json({url: 'https://audio.example/' + JSON.parse(body).token});
      return new Response(Uint8Array.of(Number(new URL(url).pathname.slice(1))));
    },
    performance: {now: () => time},
    setInterval: callback => { idle = callback; },
    setTimeout: (callback, ms) => ms === 3000 ? (motionTimeout = callback, 0) : setTimer(callback, ms),
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {configurable: true, value});
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  t.mock.method(Date, 'now', () => time);
  await import('../dist/main.mjs?test=' + ++run);
  const element = selector => document.querySelector(selector);
  const click = selector => {
    gesture = true;
    element(selector).emit('click');
    gesture = false;
    return settle();
  };
  const sample = alpha => window.emit('devicemotion', {rotationRate: {alpha}});
  return {
    calls, document, element, click,
    context: () => context,
    finish: () => source.onended(),
    allowMotion() { denied = false; },
    async enable() {
      await click('.enable');
      sample(0);
      await settle();
    },
    async noMotion() {
      await click('.enable');
      sample(null);
      motionTimeout?.();
      await settle();
    },
    async spin(from, to, alpha = 210) {
      for (time = from; time <= to; time += 50) sample(alpha);
      await settle();
    },
    idle(at) { time = at; idle(); },
  };
}

test('one gesture grants permissions and unlocks audio; a second spin interrupts playback', async t => {
  const page = await app(t);
  await page.enable();
  assert.equal(page.element('.setup').open, false);
  assert.match(page.element('.announcement').textContent, /Spin the phone/);
  assert.deepEqual(page.calls.slice(0, 6), ['gesture resume', 'silent', 'Motion', 'Orientation', 'wake lock', 'register']);
  await page.spin(0, 250);
  await page.spin(300, 300, 0);
  await page.spin(1750, 2000);
  const plays = page.calls.filter(call => call.startsWith('play '));
  assert.equal(plays.length, 2);
  assert.notEqual(plays[0], plays[1]);
  assert.deepEqual(page.calls.slice(-3), [plays[0], 'stop', plays[1]]);
  assert.match(page.element('.motion-debug').textContent, /210.*2/);
  page.context().state = 'interrupted';
  page.document.emit('visibilitychange');
  assert.equal(page.calls.at(-1), 'resume');

  page.finish();
  page.idle(125000);
  assert.ok(!page.element('.idle-dialog').open);
  page.context().state = 'suspended';
  page.idle(126000);
  assert.equal(page.element('.idle-dialog').open, true);
  page.context().state = 'suspended';
  await page.click('.activate');
  assert.equal(page.element('.idle-dialog').open, false);
  assert.equal(page.calls.at(-1), 'gesture resume');
  assert.equal(page.calls.filter(call => call === 'register').length, 1);
});

test('denied motion displays bilingual retry instructions and a later grant enables playback', async t => {
  const page = await app(t, {denied: true});
  await page.click('.enable');
  assert.match(page.element('[role="status"]').textContent, /Motion permission denied/);
  assert.match(page.element('[role="status"]').textContent, /許可/);
  assert.equal(page.element('.enable').disabled, false);
  assert.equal(page.calls.includes('register'), false);
  page.allowMotion();
  await page.enable();
  await page.spin(0, 250);
  assert.match(page.calls.at(-1), /^play /);
});

test('a browser without usable motion samples gets bilingual phone guidance and can retry', async t => {
  const page = await app(t, {permissionApi: false});
  await page.noMotion();
  assert.match(page.element('[role="status"]').textContent, /対応するスマートフォン/);
  assert.match(page.element('[role="status"]').textContent, /supported phone/);
  assert.equal(page.element('.enable').disabled, false);
  assert.equal(page.calls.includes('register'), false);
  await page.enable();
  await page.spin(0, 250);
  assert.match(page.calls.at(-1), /^play /);
});

test('a fresh session can spin and play after reopening the prepared pack offline', async t => {
  const storage = new Map();
  await t.test('first open downloads 18 recordings into its own cache', async t => {
    const page = await app(t, {storage});
    await page.enable();
    assert.ok(page.calls.includes('fetch'));
    assert.equal(storage.get('fukuoka-spin-audio-v1:https://example.com/')?.size, 19);
  });
  await t.test('offline reopen uses the saved recordings without a network request', async t => {
    const page = await app(t, {storage, offline: true});
    await page.enable();
    await page.spin(0, 250);
    assert.match(page.calls.at(-1), /^play /);
    assert.equal(page.calls.includes('fetch'), false);
  });
});
