import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { preparePack } from '../dist/offline.mjs';

test('downloads 36 recordings and reopens them offline without static Response.json', async t => {
  t.mock.method(Response, 'json', () => assert.fail('not available on older Safari'));
  const cache = new Map();
  const storage = {match: async key => cache.get(key)?.clone(), put: async (key, value) => cache.set(key, value)};
  const catalog = Array.from({length: 45}, (_, i) => ({id: String(i), token: 'fixture'}));
  const list = async () => catalog;
  const load = async () => new Uint8Array([1, 2, 3]).buffer;
  const pack = await preparePack(storage, 'https://example.com/player/', {list, load});
  assert.equal(pack.entries.length, 36);
  assert.equal(cache.size, 37);
  const fail = () => { throw Error('No internet'); };
  const reopened = await preparePack(storage, 'https://example.com/player/', {list: fail, load: fail});
  assert.deepEqual(reopened.entries, pack.entries);
  assert.deepEqual(new Uint8Array(await reopened.load(reopened.entries[0])), new Uint8Array([1, 2, 3]));
});

test('enriches a legacy offline pack without redownloading audio', async () => {
  const scope = 'https://example.com/player/';
  const entries = Array.from({length: 36}, (_, i) => ({id: String(i)}));
  const records = new Map(entries.map(({id}) => [scope + '.offline-audio/' + id, new Response('audio')]));
  records.set(scope + '.offline-audio/manifest', Response.json(entries));
  const cache = {match: async key => records.get(key)?.clone(), put: async (key, value) => records.set(key, value)};
  const pack = await preparePack(cache, scope, {
    list: async () => entries.map(entry => ({...entry, categoryCode: 'A', createdAt: '2026-10-17T00:00:00Z', durationSeconds: 42})),
    load: () => assert.fail('existing audio should not be downloaded again'),
  });
  assert.equal(pack.entries[0].categoryCode, 'A');
  assert.equal(pack.entries[0].durationSeconds, 42);
});

test('the service worker caches motion and serves the shell for an offline tuned URL', async () => {
  const scope = 'https://example.com/player/';
  const dist = new URL('../dist/', import.meta.url);
  const files = new Map();
  const handlers = new Map();
  const cache = {
    async addAll(requests) {
      for (const {url} of requests) {
        files.set(url, await readFile(new URL(url.slice(scope.length), dist)));
      }
    },
    async match(request) { return files.get(request.url ?? request); },
  };
  runInNewContext(await readFile(new URL('sw.js', dist), 'utf8'), {
    URL, Request,
    caches: {open: async name => {
      assert.equal(name, 'fukuoka-spin-shell-20261213-4');
      return cache;
    }},
    fetch: async () => { throw Error('Offline'); },
    self: {
      registration: {scope},
      addEventListener: (type, handler) => handlers.set(type, handler),
      skipWaiting() {},
    },
  });
  let installed;
  handlers.get('install')({waitUntil: work => { installed = work; }});
  await installed;
  const index = files.get(scope + 'index.html').toString();
  const main = new URL(index.match(/src="(\.\/main\.mjs\?v=[^"]+)"/)[1], scope);
  const motion = new URL(files.get(main.href).toString().match(/'(\.\/motion\.mjs\?v=[^']+)'/)[1], main);
  const requestOffline = request => new Promise(resolve => handlers.get('fetch')({
    request: {method: 'GET', ...request}, respondWith: resolve,
  }));
  assert.equal((await requestOffline({mode: 'navigate', url: scope + '?spin=200'})).toString(), index);
  assert.match((await requestOffline({url: motion.href})).toString(), /export function makeSpinDetector/);
});

test('legacy pack stays usable offline and downloads only the missing 18 online', async () => {
  const scope = 'https://example.com/';
  const entries = Array.from({length: 36}, (_, i) => ({id: String(i)}));
  const data = new Map(entries.slice(0, 18).map(({id}) => [scope + '.offline-audio/' + id, new Response('audio')]));
  data.set(scope + '.offline-audio/manifest', new Response(JSON.stringify(entries.slice(0, 18))));
  const cache = {match: async key => data.get(key)?.clone(), put: async (key, value) => data.set(key, value)};
  const old = await preparePack(cache, scope, {list: async () => { throw Error('offline'); }});
  assert.equal(old.entries.length, 18);
  let downloads = 0;
  const upgraded = await preparePack(cache, scope, {
    list: async () => entries,
    load: async () => { downloads++; return Uint8Array.of(1); },
  });
  assert.equal(downloads, 18);
  assert.equal(upgraded.entries.length, 36);
});
