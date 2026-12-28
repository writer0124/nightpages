'use strict';

const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/service-worker.js'), 'utf8');
const scope = 'https://example.test/nightpages/';
const prefix = 'night-pages:release:' + encodeURIComponent(scope) + ':';
const oldName = prefix + 'old';
const newName = prefix + 'new';
const metadata = scope + '__night_pages_metadata__';
const migration = scope + '__night_pages_migration__';
const core = ['index.html', 'offline.html', 'assets/style.css'];
const toc = 'books/story/index.html';
const chapter = 'books/story/one/index.html';
const cover = 'assets/covers/story.webp';
const late = 'books/other/one/index.html';
const lateDuringActivation = 'books/other/two/index.html';
const uncached = 'books/other/three/index.html';
const removed = 'books/removed/one/index.html';
const gated = 'books/adult/one/index.html';
const oldFiles = {
  'index.html': 'old index',
  'offline.html': '<base href="__APP_BASE__">Offline',
  'assets/style.css': 'old styles',
  [toc]: 'TOC',
  [chapter]: 'expanded summary',
  [cover]: 'cover',
  [late]: 'old late chapter',
  [lateDuringActivation]: 'unchanged late chapter',
  [removed]: 'removed chapter'
};
const files = {
  ...oldFiles,
  'index.html': 'new index',
  'assets/style.css': 'new styles',
  [chapter]: 'closed summary',
  [late]: 'new late chapter',
  [uncached]: 'not yet cached',
  [gated]: 'gated chapter'
};
delete files[removed];
function digests(values) {
  return Object.fromEntries(Object.entries(values).map(([key, content]) =>
    [key, createHash('sha256').update(content).digest('hex')]));
}
const config = {
  mode: 'release', revision: 'new', core,
  books: {story: [toc, chapter, cover], other: [late, lateDuringActivation, uncached]},
  digests: digests(files)
};

async function fixture() {
  const state = {
    fetches: [], skipped: 0, claimed: 0, now: 1000, offline: false,
    failPut: () => false, network: key => new Response(files[key], {
      status: key in files ? 200 : 404
    })
  };
  const stores = new Map();
  const caches = {
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async open(name) {
      if (stores.has(name)) return stores.get(name);
      const contents = new Map();
      const key = value => typeof value === 'string' ? value : value.url;
      const store = {
        async keys() { return [...contents.keys()].map(url => new Request(url)); },
        async match(request) { return contents.get(key(request))?.clone(); },
        async delete(request) { return contents.delete(key(request)); },
        async put(request, response) {
          if (state.failPut(name, key(request))) throw Error('Quota exceeded');
          contents.set(key(request), response.clone());
        }
      };
      stores.set(name, store);
      return store;
    }
  };
  const events = {};
  const self = {
    registration: {scope},
    addEventListener(name, handler) { events[name] = handler; },
    async skipWaiting() { state.skipped++; },
    clients: {async claim() { state.claimed++; }}
  };
  const fetch = async (request, options) => {
    const url = new URL(typeof request === 'string' ? request : request.url);
    const key = url.pathname.slice(new URL(scope).pathname.length);
    const revision = url.searchParams.get('__night_pages_revision__');
    state.fetches.push({key, revision, cache: options.cache});
    if (state.offline) throw Error('Offline');
    return state.network(key, revision);
  };
  vm.runInNewContext(source.replace('__NIGHT_PAGES_CONFIG__', JSON.stringify(config)), {
    self, caches, fetch, crypto: webcrypto, URL, Request, Response,
    Date: {now: () => state.now}
  });
  async function run(name, fields = {}) {
    const pending = [];
    events[name]({...fields, waitUntil: promise => pending.push(promise)});
    await Promise.all(pending);
  }
  function navigate(key) {
    let response;
    const done = run('fetch', {
      request: {url: new URL(key, scope).href, method: 'GET', mode: 'navigate'},
      respondWith: value => { response = value; }
    });
    return {response, done};
  }
  async function message(type, book) {
    const replies = [];
    await run('message', {
      data: {type, book}, ports: [{postMessage: data => replies.push(structuredClone(data))}]
    });
    return replies;
  }
  const old = await caches.open(oldName);
  for (const key of [...core, toc, chapter, cover, removed]) {
    await old.put(scope + key, new Response(oldFiles[key]));
  }
  // Legacy META knows the expected build digest, even when runtime fetches
  // have overwritten cached bytes with a different published version.
  await old.put(metadata, new Response(JSON.stringify(config.digests)));
  return {state, caches, old, run, navigate, message};
}

async function migrationAndRuntime() {
  const {state, caches, old, run, navigate, message} = await fixture();
  const foreign = [
    'night-pages:preview:' + encodeURIComponent(scope) + ':old',
    'night-pages:release:' + encodeURIComponent(scope + 'other/') + ':old',
    'another-app'
  ];
  for (const name of foreign) await (await caches.open(name)).put(scope + gated, new Response('foreign'));
  await old.put(scope + late, new Response(oldFiles[late]));
  await run('install');
  assert.equal(state.skipped, 1);
  assert.deepEqual(state.fetches.map(call => call.key).sort(),
    ['index.html', 'assets/style.css', chapter, late].sort());
  assert(state.fetches.every(call => call.cache === 'no-store' && call.revision === 'new'));
  assert((await caches.keys()).includes(oldName));
  assert.equal(await (await old.match(scope + chapter)).text(), oldFiles[chapter]);

  // A download that completes after installation must survive activation.
  await old.put(scope + lateDuringActivation, new Response(oldFiles[lateDuringActivation]));
  state.offline = true;
  await run('activate');
  assert.equal(state.claimed, 1);
  assert.deepEqual((await caches.keys()).sort(), [newName, ...foreign].sort());
  const current = await caches.open(newName);
  assert.deepEqual(await (await current.match(metadata)).json(), config.digests);
  assert.equal(await current.match(migration), undefined);
  assert.equal(await current.match(scope + removed), undefined);
  assert.equal(await current.match(scope + gated), undefined);
  assert.equal(await navigate(removed).response, undefined);
  assert.deepEqual(await message('STATUS', 'story'), [
    {complete: true, count: 6, total: 6, revision: 'new'}
  ]);
  assert.deepEqual(await message('STATUS', 'other'), [
    {complete: false, count: 5, total: 6, revision: 'new'}
  ]);
  assert.equal(await (await navigate(chapter).response).text(), files[chapter]);
  assert.equal(await (await navigate(lateDuringActivation).response).text(), files[lateDuringActivation]);
  const notSaved = await navigate(uncached).response;
  assert.equal(notSaved.status, 503);
  assert((await notSaved.text()).includes(scope));

  state.offline = false;
  const currentNetwork = state.network;
  state.network = key => new Response(oldFiles[key] || 'old CDN response');
  assert.equal(await (await navigate(chapter).response).text(), files[chapter]);
  assert.deepEqual(state.fetches.slice(-2).map(call => [call.revision, call.cache]),
    [[null, 'no-store'], ['new', 'no-store']]);
  assert.equal(await (await current.match(scope + chapter)).text(), files[chapter]);
  state.network = () => new Response('next deployment');
  assert.equal(await (await navigate(uncached).response).text(), 'next deployment');
  assert.equal(await current.match(scope + uncached), undefined);

  state.network = (key, revision) => revision ? currentNetwork(key) : new Response('old CDN response');
  assert.equal(await (await navigate(uncached).response).text(), files[uncached]);
  assert.deepEqual(await message('STATUS', 'other'), [
    {complete: true, count: 6, total: 6, revision: 'new'}
  ]);
  await current.delete(scope + uncached);
  state.network = currentNetwork;
  const replies = await message('DOWNLOAD_BOOK', 'other');
  assert.deepEqual(replies.slice(0, -1).map(reply => reply.count), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(replies.at(-1), {complete: true, count: 6, total: 6, revision: 'new'});
  state.offline = true;
  assert.equal(await (await navigate(uncached).response).text(), files[uncached]);
  assert((await message('DOWNLOAD_BOOK', 'unknown'))[0].error);
}

async function failedInstallKeepsPrevious() {
  for (const failure of ['offline', '404', 'hash mismatch', 'quota']) {
    const {state, old, caches, run} = await fixture();
    const currentNetwork = state.network;
    state.network = key => {
      if (key !== chapter) return currentNetwork(key);
      if (failure === 'offline') throw Error('Network unavailable');
      if (failure === '404') return new Response('missing', {status: 404});
      if (failure === 'hash mismatch') return new Response(oldFiles[chapter]);
      return currentNetwork(key);
    };
    state.failPut = (name, url) => failure === 'quota' && name === newName && url === scope + chapter;
    await assert.rejects(run('install'), failure);
    assert.equal(state.skipped, 0);
    assert.equal(state.claimed, 0);
    assert.deepEqual(await caches.keys(), [oldName]);
    assert.equal(await (await old.match(scope + chapter)).text(), oldFiles[chapter]);
    state.network = currentNetwork;
    state.failPut = () => false;
    await run('install');
    await run('activate');
    assert.equal(state.skipped, 1);
    assert.deepEqual(await caches.keys(), [newName]);
  }
}

async function retriesAnIncompleteSameRevision() {
  const {state, caches, run} = await fixture();
  const partial = await caches.open(newName);
  await partial.put(scope + chapter, new Response(oldFiles[chapter]));
  await partial.put(scope + late, new Response(oldFiles[late]));
  const currentNetwork = state.network;
  state.network = () => { throw Error('Offline'); };
  await assert.rejects(run('install'));
  assert.deepEqual(await caches.keys(), [oldName, newName]);
  assert.equal(state.skipped, 0);
  state.network = currentNetwork;
  await run('install');
  assert.equal(await (await partial.match(scope + chapter)).text(), files[chapter]);
  assert.equal(await (await partial.match(scope + late)).text(), files[late]);
}

async function lateFailureAndRetry() {
  const {state, old, caches, run, navigate} = await fixture();
  await run('install');
  await old.put(scope + late, new Response(oldFiles[late]));
  await old.put(scope + lateDuringActivation, new Response(oldFiles[lateDuringActivation]));
  state.offline = true;
  state.failPut = (name, url) => name === newName && url === scope + lateDuringActivation;
  await run('activate');
  assert.equal(state.claimed, 1);
  assert((await caches.keys()).includes(oldName));
  assert.equal((await navigate(late).response).status, 503);
  assert.equal(await (await navigate(lateDuringActivation).response).text(), files[lateDuringActivation]);
  const future = prefix + 'future';
  await caches.open(future);
  state.offline = false;
  state.failPut = () => false;
  state.now += 31000;
  await navigate('index.html').done;
  assert.deepEqual((await caches.keys()).sort(), [newName, future].sort());
  state.offline = true;
  assert.equal(await (await navigate(late).response).text(), files[late]);
  assert.equal(await (await navigate(lateDuringActivation).response).text(), files[lateDuringActivation]);
}

async function writesDuringActivation() {
  const {state, old, caches, run, navigate} = await fixture();
  await run('install');
  await old.put(scope + late, new Response(oldFiles[late]));
  const currentNetwork = state.network;
  state.network = async key => {
    if (key === late) {
      await old.put(scope + lateDuringActivation, new Response(oldFiles[lateDuringActivation]));
    }
    return currentNetwork(key);
  };
  await run('activate');
  assert.deepEqual(await caches.keys(), [newName]);
  state.offline = true;
  assert.equal(await (await navigate(lateDuringActivation).response).text(), files[lateDuringActivation]);
}

(async () => {
  await migrationAndRuntime();
  await failedInstallKeepsPrevious();
  await retriesAnIncompleteSameRevision();
  await lateFailureAndRetry();
  await writesDuringActivation();
  console.log('Service worker migration, offline storage, stale responses and recovery passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
