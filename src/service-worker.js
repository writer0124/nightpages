/* Generated allowlist: no manuscripts or arbitrary URLs are cached. */
'use strict';
const CONFIG=__NIGHT_PAGES_CONFIG__;
const BASE=self.registration.scope;
const PREFIX='night-pages:'+CONFIG.mode+':'+encodeURIComponent(BASE)+':';
const NAME=PREFIX+CONFIG.revision;
const META=new URL('__night_pages_metadata__',BASE).href;
const MIGRATION=new URL('__night_pages_migration__',BASE).href;
const ALLOWED=new Set(Object.keys(CONFIG.digests));
const jobs=new Map();
function canonical(value){const url=new URL(value,BASE);if(url.origin!==new URL(BASE).origin || !url.href.startsWith(BASE))return null;let path=url.pathname.slice(new URL(BASE).pathname.length);if(path.endsWith('/') || !path)path+='index.html';return ALLOWED.has(path)?path:null;}
function address(path){return new URL(path,BASE).href;}
function revisionAddress(path) {
  const url=new URL(path,BASE);
  url.searchParams.set('__night_pages_revision__',CONFIG.revision);
  return url.href;
}
async function matchesDigest(response,path) {
  if(!response?.ok) return false;
  const bytes=await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer());
  const digest=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
  return digest===CONFIG.digests[path];
}
async function refreshFile(path) {
  const response=await fetch(revisionAddress(path),{cache:'no-store'});
  if(response.status===404 || response.status===410) throw Error('有頁面已更新或撤下，請連線重新開啟作品。');
  if(!await matchesDigest(response,path)) throw Error('連線未完成，請重試。');
  return response;
}
async function cacheFile(path,cache) {
  await cache.put(address(path),await refreshFile(path));
}
async function previousCaches(names) {
  if(!names.length) return [];
  const present=new Set(await caches.keys());
  return Promise.all(names.filter(name=>present.has(name)).map(name=>caches.open(name)));
}
async function migrationFiles(previous,core=[]) {
  const files=new Map(core.map(path=>[path,[]]));
  for(const old of previous) {
    for(const request of await old.keys()) {
      const path=canonical(request.url);
      if(!path) continue;
      if(!files.has(path)) files.set(path,[]);
      files.get(path).push({old,request});
    }
  }
  return files;
}
async function stageFiles(cache,files,verifyCurrent=false) {
  const entries=files.entries();
  let failure;
  async function stageNext() {
    for(const [path,sources] of entries) {
      if(failure) return;
      try {
        const present=await cache.match(address(path));
        if(present && (!verifyCurrent || await matchesDigest(present,path))) continue;
        let reusable;
        for(const {old,request} of sources) {
          const item=await old.match(request);
          if(await matchesDigest(item,path)) {
            reusable=item;
            break;
          }
        }
        await cache.put(address(path),reusable || await refreshFile(path));
      } catch(error) {
        failure=error;
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(6,files.size)},stageNext));
  if(failure) throw failure;
}
async function install() {
  const names=await caches.keys();
  const previous=names.filter(name=>name.startsWith(PREFIX) && name!==NAME);
  const verifyCurrent=names.includes(NAME);
  try {
    const cache=await caches.open(NAME);
    const files=await migrationFiles(await previousCaches(previous),CONFIG.core);
    if(verifyCurrent) {
      for(const request of await cache.keys()) {
        const path=canonical(request.url);
        if(path && !files.has(path)) files.set(path,[]);
      }
    }
    await stageFiles(cache,files,verifyCurrent);
    await cache.put(META,new Response(JSON.stringify(CONFIG.digests)));
    if(previous.length) await cache.put(MIGRATION,new Response(JSON.stringify(previous)));
    await self.skipWaiting();
  } catch(error) {
    if(!verifyCurrent) await caches.delete(NAME).catch(()=>{});
    throw error;
  }
}
async function migrationNames(cache) {
  const record=await cache.match(MIGRATION);
  return record ? await record.json() : [];
}
let migration;
let retryAfter=0;
function finishMigration() {
  if(migration || Date.now()<retryAfter) return migration || Promise.resolve();
  migration=(async()=>{
    const cache=await caches.open(NAME);
    const names=await migrationNames(cache);
    if(!names.length) return;
    const previous=await previousCaches(names);
    const files=await migrationFiles(previous);
    await stageFiles(cache,files);
    // Check for new keys written by pending downloads during the first pass.
    const lateFiles=await migrationFiles(previous);
    for(const path of files.keys()) lateFiles.delete(path);
    await stageFiles(cache,lateFiles);
    for(const name of names) await caches.delete(name);
    await cache.delete(MIGRATION);
  })().catch(()=>{
    // A late file can fail to refresh. Keep the source and retry after reconnecting.
    retryAfter=Date.now()+30000;
    migration=null;
  });
  return migration;
}
self.addEventListener('install',event=>event.waitUntil(install()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  await finishMigration();
  await self.clients.claim();
})()));
async function unavailable(){const cache=await caches.open(NAME);const fallback=await cache.match(address('offline.html'));let html=fallback?await fallback.text():'<h1>這一頁尚未儲存供離線閱讀</h1>';html=html.replace('__APP_BASE__',BASE);return new Response(html,{status:503,headers:{'Content-Type':'text/html; charset=utf-8'}});}
async function cachedFile(cache,path) {
  const cached=await cache.match(address(path));
  if(cached) return cached;
  for(const old of await previousCaches(await migrationNames(cache))) {
    const item=await old.match(address(path));
    if(await matchesDigest(item,path)) return item;
  }
}
async function networkFirst(request,path) {
  const cache=await caches.open(NAME);
  let response;
  try {
    response=await fetch(request,{cache:'no-store'});
    if(response.status===404 || response.status===410) {
      await cache.delete(address(path));
      return response;
    }
    if(response.ok) {
      const current=await matchesDigest(response,path);
      if(!current) {
        const fresh=await fetch(revisionAddress(path),{cache:'no-store'});
        if(await matchesDigest(fresh,path)) response=fresh;
        else return await cachedFile(cache,path) || (fresh.ok ? fresh : response);
      }
      await cache.put(address(path),response.clone()).catch(()=>{});
      return response;
    }
  } catch(_) {}
  return await cachedFile(cache,path) || response || (request.mode==='navigate'?await unavailable():new Response('',{status:503}));
}
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET') return;
  const path=canonical(event.request.url);
  if(!path) return;
  event.respondWith(networkFirst(event.request,path));
  event.waitUntil(finishMigration());
});
function bookFiles(book){if(!Object.prototype.hasOwnProperty.call(CONFIG.books,book))throw Error('找不到可儲存的作品。');return Array.from(new Set(CONFIG.core.concat(CONFIG.books[book])));}
async function status(book){const files=bookFiles(book),cache=await caches.open(NAME);let count=0;for(const path of files)if(await cache.match(address(path)))count++;return {complete:count===files.length,count:count,total:files.length,revision:CONFIG.revision};}
self.addEventListener('message',event=>{const port=event.ports && event.ports[0];if(!port)return;const message=event.data || {};
event.waitUntil((async()=>{try{
if(message.type==='STATUS'){port.postMessage(await status(message.book));return;}
if(message.type!=='DOWNLOAD_BOOK')throw Error('不支援的離線操作。');
const files=bookFiles(message.book);
if(!jobs.has(message.book))jobs.set(message.book,(async()=>{const cache=await caches.open(NAME);let count=0;for(const path of files){if(!await cache.match(address(path)))await cacheFile(path,cache);count++;port.postMessage({type:'progress',count:count,total:files.length});}const result=await status(message.book);if(!result.complete)throw Error('部分資源未儲存成功。');return result;})().finally(()=>jobs.delete(message.book)));
port.postMessage(await jobs.get(message.book));
}catch(error){port.postMessage({error:error.message && /[\u4e00-\u9fff]/.test(error.message)?error.message:'儲存未完成，請檢查連線和可用空間後重試。'});}})());});
