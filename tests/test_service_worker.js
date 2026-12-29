'use strict';

const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const {gzipSync} = require('node:zlib');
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
const shelfCover = 'assets/covers/story-small.webp';
const vignette = 'assets/vignettes/story.webp';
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
  [shelfCover]: 'shelf cover',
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
  [vignette]: 'book-only artwork',
  [gated]: 'gated chapter'
};
delete files[removed];
function digests(values) {
  return Object.fromEntries(Object.entries(values).map(([key, content]) =>
    [key, createHash('sha256').update(content).digest('hex')]));
}
const config = {
  mode: 'release', revision: 'new', core, shelf: [shelfCover],
  books: {story: [toc, chapter, cover, shelfCover, vignette], other: [late, lateDuringActivation, uncached, cover]},
  autoPages: [toc, chapter, late, lateDuringActivation, uncached],
  digests: digests(files)
};

async function fixture(withPrevious = true, extraConfig = {}) {
  const state = {
    fetches: [], notices: [], skipped: 0, claimed: 0, now: 1000, offline: false,
    openUrls: [],
    beforePut: async () => {},
    failPut: () => false, network: key => new Response(files[key], {
      status: key in files ? 200 : 404
    })
  };
  const stores = new Map();
  const caches = {
    async keys() { return [...stores.keys()]; },
    async match(request, {cacheName} = {}) { return stores.get(cacheName)?.match(request); },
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
          await state.beforePut(name, key(request));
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
    clients: {
      async claim() { state.claimed++; },
      async matchAll() {
        return [{postMessage: data => state.notices.push(structuredClone(data))}, ...state.openUrls.map(url => ({url, postMessage() {}}))];
      }
    }
  };
  const fetch = async (request, options) => {
    if (options.signal?.aborted) throw options.signal.reason;
    const url = new URL(typeof request === 'string' ? request : request.url);
    const key = url.pathname.slice(new URL(scope).pathname.length);
    const revision = url.searchParams.get('__night_pages_revision__');
    state.fetches.push({key, revision, cache: options.cache, method: options.method || 'GET'});
    if (state.offline) throw Error('Offline');
    return state.network(key, revision, options.method || 'GET', options.signal);
  };
  vm.runInNewContext(source.replace('__NIGHT_PAGES_CONFIG__', JSON.stringify({...config, ...extraConfig})), {
    self, caches, fetch, crypto: webcrypto, URL, Request, Response,
    Date: {now: () => state.now}, AbortSignal, AbortController, DecompressionStream, setTimeout, clearTimeout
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
  async function message(type, book, source) {
    const replies = [];
    await run('message', {
      data: {type, book}, source, ports: [{postMessage: data => replies.push(structuredClone(data))}]
    });
    return replies;
  }
  let old;
  if (withPrevious) {
    old = await caches.open(oldName);
    for (const key of [...core, toc, chapter, cover, shelfCover, removed]) {
      await old.put(scope + key, new Response(oldFiles[key]));
    }
    // A legacy index lists release digests, even when stored bytes are stale.
    await old.put(metadata, new Response(JSON.stringify(config.digests)));
  }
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
    ['index.html', 'assets/style.css', chapter, vignette, late].sort());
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
    {complete: true, count: 2, total: 2, revision: 'new'}
  ]);
  assert.deepEqual(await message('STATUS', 'other'), [
    {complete: false, count: 2, total: 3, revision: 'new'}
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
    {complete: true, count: 3, total: 3, revision: 'new'}
  ]);
  await current.delete(scope + uncached);
  state.network = currentNetwork;
  const replies = await message('DOWNLOAD_BOOK', 'other');
  assert.deepEqual(replies.slice(0, -1).map(reply => reply.count), [1, 2, 3]);
  assert.deepEqual(replies.at(-1), {complete: true, count: 3, total: 3, revision: 'new'});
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

async function freshShelfAndResumableBook() {
  const {state, caches, run, navigate, message} = await fixture(false);
  const network = state.network;
  state.network = (key, revision) => key === shelfCover && !revision ? new Response('stale cover') : network(key);
  await run('install');
  await run('activate');
  assert.deepEqual(state.fetches.filter(call => call.key === shelfCover).map(call => [call.revision, call.cache]),
    [[null, 'force-cache'], ['new', 'no-store']]);
  assert.deepEqual(new Set(state.fetches.map(call => call.key)), new Set([...core, shelfCover]));
  assert.deepEqual(await message('STATUS', 'story'), [{complete: false, count: 0, total: 2, revision: 'new'}]);
  const warmRequests = state.fetches.length;
  state.offline = true;
  assert.equal(await (await navigate(shelfCover).response).text(), files[shelfCover]);
  assert.equal(state.fetches.length, warmRequests);
  assert.equal((await navigate(toc).response).status, 503);

  state.offline = false;
  state.network = key => key === chapter ? new Response('network failure', {status: 503}) : network(key);
  assert((await message('DOWNLOAD_BOOK', 'story')).at(-1).error);
  assert.deepEqual(await message('STATUS', 'story'), [{complete: false, count: 1, total: 2, revision: 'new'}]);
  const current = await caches.open(newName);
  assert.equal(await (await current.match(scope + vignette)).text(), files[vignette]);
  state.network = network;
  const before = state.fetches.length;
  assert.deepEqual((await message('DOWNLOAD_BOOK', 'story')).at(-1), {complete: true, count: 2, total: 2, revision: 'new'});
  assert.deepEqual(state.fetches.slice(before).map(call => call.key), [chapter]);
  state.offline = true;
  for (const key of [toc, chapter, cover, vignette]) assert.equal(await (await navigate(key).response).text(), files[key]);
  await current.delete(scope + vignette);
  assert.deepEqual(await message('STATUS', 'story'), [{complete: false, count: 2, total: 2, revision: 'new'}]);
}

async function optionalFailureAndSelectiveRemoval() {
  const {state, caches, run, navigate, message} = await fixture(false);
  const network = state.network;
  state.network = key => key === shelfCover ? new Response('temporarily missing', {status: 503}) : network(key);
  await run('install');
  await run('activate');
  assert.equal(state.claimed,1);
  assert.equal(await (await caches.open(newName)).match(scope + shelfCover),undefined);
  state.network=network;
  assert.equal(await (await navigate(shelfCover).response).text(),files[shelfCover]);
  assert((await message('DOWNLOAD_BOOK','story')).at(-1).complete);
  assert((await message('DOWNLOAD_BOOK','other')).at(-1).complete);
  assert.deepEqual(await message('DELETE_BOOK','story'),[{removed:true}]);
  assert.deepEqual(await message('DELETE_BOOK','story'),[{removed:false}]);
  state.offline=true;
  assert.equal((await navigate(toc).response).status,503);
  assert.equal((await navigate(chapter).response).status,503);
  assert.equal((await navigate(vignette).response).status,503);
  assert.equal(await (await navigate(shelfCover).response).text(),files[shelfCover]);
  assert.equal(await (await navigate(cover).response).text(),files[cover]);
  assert.equal(await (await navigate(uncached).response).text(),files[uncached]);
  assert.deepEqual(await message('STATUS','other'),[{complete:true,count:3,total:3,revision:'new'}]);
}

async function slowNavigationStillChecksWithdrawnPage() {
  const {state, caches, run, navigate, message} = await fixture(false);
  await run('install');
  await run('activate');
  assert((await message('DOWNLOAD_BOOK','story')).at(-1).complete);
  const network=state.network;
  let answer;
  state.network=(key)=>key===chapter ? new Promise(resolve=>{answer=resolve;}) : network(key);
  const navigation=navigate(chapter);
  const readable=await Promise.race([navigation.response,new Promise((_,reject)=>setTimeout(()=>reject(Error('Cached response took too long')),1200))]);
  assert.equal(await readable.text(),files[chapter]);
  answer(new Response('withdrawn',{status:410}));
  await navigation.done;
  assert(state.notices.some(notice => notice.type === 'OFFLINE_STATUS_CHANGED' && notice.book === 'story'));
  assert.equal(await (await caches.open(newName)).match(scope+chapter),undefined);
  state.offline=true;
  assert.equal((await navigate(chapter).response).status,503);
}

async function clearingWaitsForAnInFlightCacheWrite() {
  const {state, run, navigate, message} = await fixture(false);
  await run('install');
  await run('activate');
  let release;
  const writing = new Promise(resolve => {
    state.beforePut = (name, url) => {
      if (url === scope + chapter) return new Promise(finish => { release = finish; resolve(); });
    };
  });
  const online = navigate(chapter);
  await writing;
  const removal = message('DELETE_BOOK', 'story');
  const nextStatus = message('STATUS', 'story');
  release();
  assert.equal((await online.response).status, 200);
  await online.done;
  assert.deepEqual(await removal, [{removed: true}]);
  assert.deepEqual(await nextStatus, [{complete: false, count: 0, total: 2, revision: 'new'}]);
  state.offline = true;
  assert.equal((await navigate(chapter).response).status, 503);
}

async function oldWorkerClearSurvivesActivation() {
  const {state, old, caches, run, navigate, message} = await fixture();
  await run('install');
  const staged = await caches.open(newName);
  assert(await staged.match(scope + chapter));
  for (const file of [toc, chapter, cover]) await old.delete(scope + file);
  await run('activate');
  assert.deepEqual(await message('STATUS', 'story'), [{complete: false, count: 0, total: 2, revision: 'new'}]);
  assert.equal(await staged.match(scope + vignette), undefined);
  assert(await staged.match(scope + shelfCover));
  state.offline = true;
  assert.equal((await navigate(chapter).response).status, 503);
}

async function initialDirectChapterCachesItsPublicContents() {
  const {state, run, navigate, message} = await fixture(false);
  await run('install');
  await run('activate');
  const before = state.fetches.length;
  await message('CACHE_OPEN_BOOK_PAGE', 'other', {url: 'https://other.test/nightpages/' + chapter});
  await message('CACHE_OPEN_BOOK_PAGE', 'other', {url: scope + gated});
  await message('CACHE_OPEN_BOOK_PAGE', 'other', {url: scope + 'books/story/one/?start=1'});
  assert.deepEqual(state.fetches.slice(before).map(call => call.key), [toc, chapter]);
  state.offline = true;
  assert.equal((await navigate(chapter).response).status, 200);
  assert.equal((await navigate(toc).response).status, 200);
  state.offline = false;
  assert((await message('DELETE_BOOK', 'story')).at(-1).removed);
  await message('CACHE_OPEN_BOOK_PAGE', 'story', {url: scope + chapter});
  const online = navigate(chapter);
  assert.equal((await online.response).status, 200);
  await online.done;
  state.offline = true;
  assert.equal((await navigate(chapter).response).status, 503);
  assert.equal((await navigate(toc).response).status, 503);
}

async function directChapterWarmsBeforeTheWorkerClaimsClients() {
  const {state, caches, run} = await fixture(false);
  state.openUrls = [scope + chapter, scope + gated];
  await run('install');
  await run('activate');
  const cache = await caches.open(newName);
  assert.equal(state.claimed, 1);
  assert(await cache.match(scope + chapter));
  assert(await cache.match(scope + toc));
  assert.equal(await cache.match(scope + gated), undefined);
}

async function runtimePackIsVerifiedWithARegularFileFallback() {
  const pack = 'assets/runtime-pack.bin';
  const css = 'assets/style.css';
  for (const [backup, standalone, succeeds] of [
    [files[css], null, true], ['outdated packed CSS', files[css], true], ['outdated packed CSS', null, false]
  ]) {
    const {state, caches, run} = await fixture(false, {packedRuntime: pack});
    const normal = state.network;
    state.network = key => key === pack ? new Response(gzipSync(JSON.stringify({[css]: backup})))
      : key === css ? new Response(standalone || 'unavailable', {status: standalone ? 200 : 503}) : normal(key);
    if (succeeds) {
      await run('install');
      assert.equal(await (await (await caches.open(newName)).match(scope + css)).text(), files[css]);
      if (backup === files[css]) assert(!state.fetches.some(call => call.key === css));
    } else {
      await assert.rejects(run('install'));
      assert.deepEqual(await caches.keys(), []);
      assert.equal(state.skipped, 0);
    }
  }
}

async function mandatoryFailureCancelsParallelInstallRequests() {
  const {state, caches, run} = await fixture(false);
  const normal = state.network;
  let startOptional;
  let cancelled = false;
  const optionalStarted = new Promise(resolve => { startOptional = resolve; });
  state.network = async (key, revision, method, signal) => {
    if (key === shelfCover) {
      startOptional();
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
        cancelled = true;
        reject(signal.reason);
      }, {once: true}));
    }
    if (key === 'assets/style.css') {
      await optionalStarted;
      return new Response('missing required file', {status:503});
    }
    return normal(key);
  };
  let timer;
  try {
    await assert.rejects(Promise.race([run('install'), new Promise((_, reject) => {
      timer=setTimeout(()=>reject(Error('Install did not settle after cancellation')),1000);
    })]), /連線未完成/);
  } finally { clearTimeout(timer); }
  assert(cancelled);
  assert.deepEqual(await caches.keys(), []);
  assert.equal(state.skipped, 0);
}

async function packedTocIsDeduplicatedAndWithdrawalWins() {
  const pack = 'assets/offline-toc/story.bin';
  for (const withdrawn of [false, true]) {
    const {state, run, message, navigate} = await fixture(false, {packedTocs:{[toc]:pack}});
    const normal = state.network;
    state.network = (key, revision, method) => key === pack ? new Response(gzipSync(files[toc]))
      : key === toc && method === 'HEAD' ? new Response(null, {status: withdrawn ? 410 : 200}) : normal(key);
    await run('install');
    await run('activate');
    const source = {url:scope + 'books/story/one/?start=1'};
    await Promise.all([message('CACHE_OPEN_BOOK_PAGE', undefined, source), message('CACHE_OPEN_BOOK_PAGE', undefined, source)]);
    assert.equal(state.fetches.filter(call => call.key === toc && call.method === 'HEAD').length, 1);
    assert.equal(state.fetches.filter(call => call.key === pack).length, withdrawn ? 0 : 1);
    assert.equal(state.fetches.filter(call => call.key === chapter && call.method === 'GET').length, 1);
    state.offline = true;
    assert.equal((await navigate(chapter).response).status, 200);
    assert.equal((await navigate(toc).response).status, withdrawn ? 503 : 200);
  }
}

(async () => {
  await migrationAndRuntime();
  await failedInstallKeepsPrevious();
  await retriesAnIncompleteSameRevision();
  await lateFailureAndRetry();
  await writesDuringActivation();
  await freshShelfAndResumableBook();
  await optionalFailureAndSelectiveRemoval();
  await slowNavigationStillChecksWithdrawnPage();
  await clearingWaitsForAnInFlightCacheWrite();
  await oldWorkerClearSurvivesActivation();
  await initialDirectChapterCachesItsPublicContents();
  await directChapterWarmsBeforeTheWorkerClaimsClients();
  await runtimePackIsVerifiedWithARegularFileFallback();
  await mandatoryFailureCancelsParallelInstallRequests();
  await packedTocIsDeduplicatedAndWithdrawalWins();
  console.log('Service worker migration, offline storage, stale responses and recovery passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
