/* Generated allowlist: no manuscripts or arbitrary URLs are cached. */
'use strict';
const CONFIG=__NIGHT_PAGES_CONFIG__;
const BASE=self.registration.scope;
const PREFIX='night-pages:'+CONFIG.mode+':'+encodeURIComponent(BASE)+':';
const NAME=PREFIX+CONFIG.revision;
const PREFERENCES=PREFIX+'preferences';
const META=new URL('__night_pages_metadata__',BASE).href;
const MIGRATION=new URL('__night_pages_migration__',BASE).href;
const ALLOWED=new Set(Object.keys(CONFIG.digests));
const SHELF=new Set(CONFIG.shelf || []);
const AUTO_PAGES=new Set(CONFIG.autoPages || []);
const jobs=new Map();
const removals=new Map();
const blocked=new Set();
const pathEpochs=new Map();
const pendingWrites=new Map();
const withdrawals=new Map();
const pageWarmups=new Map();
let packedRuntime;
function canonical(value){const url=new URL(value,BASE);if(url.origin!==new URL(BASE).origin || !url.href.startsWith(BASE))return null;let path=url.pathname.slice(new URL(BASE).pathname.length);if(path.endsWith('/') || !path)path+='index.html';return ALLOWED.has(path)?path:null;}
function address(path){return new URL(path,BASE).href;}
function isPage(path){return path.endsWith('index.html');}
function bookSlug(path) { return path.startsWith('books/') ? path.split('/')[1] : null; }
function autoSavePreference(book) { return address('__night_pages_skip_auto_save__/'+encodeURIComponent(book)); }
async function autoSaveAllowed(book) {
  return !book || !await caches.match(autoSavePreference(book),{cacheName:PREFERENCES});
}
function isBlocked(path) { return blocked.has(path) || withdrawals.has(path); }
async function notifyOfflineChange(book) {
  try {
    const clients=await self.clients.matchAll({type:'window'});
    for(const client of clients) client.postMessage({type:'OFFLINE_STATUS_CHANGED',book});
  } catch(_) {}
}
function notifyFileChange(path) {
  if(CONFIG.core.includes(path)) return notifyOfflineChange();
  return Promise.all(Object.entries(CONFIG.books).filter(([,files])=>files.includes(path)).map(([book])=>notifyOfflineChange(book)));
}
function storeFile(cache,path,response,epoch) {
  const pending=(pendingWrites.get(path) || Promise.resolve()).catch(()=>{}).then(async()=>{
    if(isBlocked(path) || pathEpochs.get(path)!==epoch) return false;
    await cache.put(address(path),response);
    return true;
  });
  pendingWrites.set(path,pending);
  return pending.finally(()=>{
    if(pendingWrites.get(path)===pending) pendingWrites.delete(path);
  });
}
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
async function unpackFile(file,contentType,signal) {
  if(!file || typeof DecompressionStream!=='function') return;
  const packed=await fetch(revisionAddress(file),{cache:'no-store',signal});
  if(!packed.ok || !packed.body) {
    packed.body?.cancel().catch(()=>{});
    return;
  }
  return new Response(packed.body.pipeThrough(new DecompressionStream('gzip')),{headers:{'Content-Type':contentType}});
}
async function refreshFile(path,reuseHTTP=false,signal) {
  try {
    if(path==='index.html') {
      const expanded=await unpackFile(CONFIG.packedHome,'text/html; charset=utf-8',signal);
      if(await matchesDigest(expanded,path)) return expanded;
    } else if(CONFIG.packedRuntime && CONFIG.core.includes(path) && path.startsWith('assets/')) {
      packedRuntime ||= unpackFile(CONFIG.packedRuntime,'application/json',signal).then(response=>response?.json()).catch(()=>null);
      const runtime=await packedRuntime;
      if(typeof runtime?.[path]==='string') {
        const type=path.endsWith('.css') ? 'text/css' : 'application/javascript';
        const expanded=new Response(runtime[path],{headers:{'Content-Type':type+'; charset=utf-8'}});
        if(await matchesDigest(expanded,path)) return expanded;
      }
    }
  } catch(_) {
    // A partial deployment or damaged pack falls back to the separately verified file.
  }
  if(reuseHTTP) {
    try {
      const response=await fetch(address(path),{cache:'force-cache',signal});
      if(await matchesDigest(response,path)) return response;
    } catch(_) {}
  }
  if(signal?.aborted) throw signal.reason;
  const response=await fetch(revisionAddress(path),{cache:'no-store',signal});
  if(response.status===404 || response.status===410) throw Error('有頁面已更新或撤下，請連線重新開啟作品。');
  if(!await matchesDigest(response,path)) throw Error('連線未完成，請重試。');
  return response;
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
function addAssetsForSavedBooks(files) {
  for(const book of Object.keys(CONFIG.books)) {
    const {pages,assets}=bookFiles(book);
    if(!pages.length || !pages.every(path=>files.has(path))) continue;
    for(const path of assets) if(!files.has(path)) files.set(path,[]);
  }
}
async function stageFiles(cache,files,{verifyCurrent=false,reuseHTTP=false,onReady=()=>{},allowMissing=()=>false,controller}={}) {
  const entries=files.entries();
  let failure;
  async function stageNext() {
    for(const [path,sources] of entries) {
      if(failure) return;
      try {
        const epoch=pathEpochs.get(path);
        const present=await cache.match(address(path));
        if(!present?.ok || verifyCurrent && !await matchesDigest(present,path)) {
          let reusable;
          for(const {old,request} of sources) {
            const item=await old.match(request);
            if(await matchesDigest(item,path)) {
              reusable=item;
              break;
            }
          }
          const response=reusable || await refreshFile(path,reuseHTTP,controller?.signal);
          if(!await storeFile(cache,path,response,epoch)) throw Error('有頁面已更新或清除，請重試。');
        }
        onReady(path);
      } catch(error) {
        if(!failure && !allowMissing(path)) {
          failure=error;
          controller?.abort();
        }
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(6,files.size)},stageNext));
  if(failure) throw failure;
}
async function install() {
  const names=await caches.keys();
  const previous=names.filter(name=>name.startsWith(PREFIX) && name!==NAME && name!==PREFERENCES);
  const verifyCurrent=names.includes(NAME);
  try {
    const cache=await caches.open(NAME);
    const files=await migrationFiles(await previousCaches(previous),CONFIG.core.concat(CONFIG.shelf || []));
    if(verifyCurrent) {
      for(const request of await cache.keys()) {
        const path=canonical(request.url);
        if(path && !files.has(path)) files.set(path,[]);
      }
    }
    if(previous.length) addAssetsForSavedBooks(files);
    await stageFiles(cache,files,{verifyCurrent,reuseHTTP:!verifyCurrent && !previous.length,allowMissing:path=>SHELF.has(path),controller:new AbortController()});
    await cache.put(META,new Response(JSON.stringify(CONFIG.digests)));
    if(previous.length) {
      const imported=[...files.keys()].filter(path=>!CONFIG.core.includes(path) && !SHELF.has(path));
      await cache.put(MIGRATION,new Response(JSON.stringify({names:previous,imported})));
    }
    await self.skipWaiting();
  } catch(error) {
    if(!verifyCurrent) await caches.delete(NAME).catch(()=>{});
    throw error;
  } finally {
    packedRuntime=null;
  }
}
async function migrationRecord(cache) {
  const record=await cache.match(MIGRATION);
  const value=record ? await record.json() : [];
  return Array.isArray(value) ? {names:value,imported:[]} : value;
}
async function migrationNames(cache) { return (await migrationRecord(cache)).names; }
let migration;
let retryAfter=0;
function finishMigration() {
  if(migration || removals.size || Date.now()<retryAfter) return migration || Promise.resolve();
  migration=(async()=>{
    const cache=await caches.open(NAME);
    const {names,imported}=await migrationRecord(cache);
    if(!names.length) return;
    const previous=await previousCaches(names);
    const files=await migrationFiles(previous);
    addAssetsForSavedBooks(files);
    if(imported.length && previous.length) {
      // The old worker could clear a book after install copied its files.
      await Promise.all(imported.filter(path=>!files.has(path)).map(path=>cache.delete(address(path))));
      await cache.put(MIGRATION,new Response(JSON.stringify(names)));
    }
    await stageFiles(cache,files,{allowMissing:path=>SHELF.has(path)});
    // Check for new keys written by pending downloads during the first pass.
    const lateFiles=await migrationFiles(previous);
    addAssetsForSavedBooks(lateFiles);
    for(const path of files.keys()) lateFiles.delete(path);
    await stageFiles(cache,lateFiles,{allowMissing:path=>SHELF.has(path)});
    for(const name of names) await caches.delete(name);
    await cache.delete(MIGRATION);
    await notifyOfflineChange();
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
  await warmOpenBooks().catch(()=>{});
  await self.clients.claim();
})()));
async function unavailable(){const cache=await caches.open(NAME);const fallback=await cache.match(address('offline.html'));let html=fallback?await fallback.text():'<h1>這一頁尚未儲存供離線閱讀</h1>';html=html.replace('__APP_BASE__',BASE);return new Response(html,{status:503,headers:{'Content-Type':'text/html; charset=utf-8'}});}
async function cachedFile(cache,path) {
  if(isBlocked(path)) return;
  const epoch=pathEpochs.get(path);
  const cached=await cache.match(address(path));
  if(cached?.ok && !isBlocked(path) && pathEpochs.get(path)===epoch) return cached;
  for(const old of await previousCaches(await migrationNames(cache))) {
    const item=await old.match(address(path));
    if(await matchesDigest(item,path) && !isBlocked(path) && pathEpochs.get(path)===epoch) return item;
  }
}
function withdrawFile(cache,path) {
  if(withdrawals.has(path)) return withdrawals.get(path);
  pathEpochs.set(path,(pathEpochs.get(path)||0)+1);
  const withdrawal=(async()=>{
    await Promise.allSettled([pendingWrites.get(path)]);
    const previous=await previousCaches(await migrationNames(cache));
    await Promise.all([cache,...previous].map(store=>store.delete(address(path))));
    await notifyFileChange(path);
  })().finally(()=>withdrawals.delete(path));
  withdrawals.set(path,withdrawal);
  return withdrawal;
}
async function networkFirst(request,path,cache,signal) {
  const epoch=pathEpochs.get(path);
  let response;
  try {
    response=await fetch(request,{cache:'no-store',signal});
    if(response.status===404 || response.status===410) {
      await withdrawFile(cache,path);
      return response;
    }
    if(response.ok) {
      const current=await matchesDigest(response,path);
      if(!current) {
        const fresh=await fetch(revisionAddress(path),{cache:'no-store',signal});
        if(fresh.status===404 || fresh.status===410) {
          await withdrawFile(cache,path);
          return fresh;
        }
        if(await matchesDigest(fresh,path)) response=fresh;
        else return await cachedFile(cache,path) || (fresh.ok ? fresh : response);
      }
      const present=await cache.match(address(path));
      const book=bookSlug(path);
      if(!present?.ok && (!book || AUTO_PAGES.has(path)) && await autoSaveAllowed(book) &&
         await storeFile(cache,path,response.clone(),epoch).catch(()=>false)) await notifyFileChange(path);
      return response;
    }
  } catch(_) {}
  return await cachedFile(cache,path) || response || (request.mode==='navigate'?await unavailable():new Response('',{status:503}));
}
async function serveAsset(request,path,cache) {
  const wide=path==='assets/window-wide.webp' ? path : 'assets/window.webp';
  const small='assets/window-mobile.webp';
  if(path===wide && ALLOWED.has(small)) {
    const compact=await cachedFile(cache,small);
    if(request.headers?.get('Save-Data')==='on') return compact || networkFirst(address(small),small,cache);
    const response=await cachedFile(cache,wide) || await networkFirst(request,wide,cache);
    return response.ok ? response : compact || response;
  }
  if(path.startsWith('assets/') || path.startsWith('icons/') || path==='manifest.webmanifest') {
    const asset=await cachedFile(cache,path);
    if(asset) return asset;
  }
  return networkFirst(request,path,cache);
}
async function timelyResponse(online,cache,path) {
  const epoch=pathEpochs.get(path);
  const cached=await cachedFile(cache,path);
  if(!cached) return online;
  let timer;
  try {
    return await Promise.race([online,new Promise(resolve=>{
      timer=setTimeout(()=>resolve(isBlocked(path) || pathEpochs.get(path)!==epoch ? online : cached),500);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
function cacheOpenedPage(cache,path,signal,source) {
  if(pageWarmups.has(path)) return pageWarmups.get(path);
  const warmup=(async()=>{
    if(!AUTO_PAGES.has(path) || pathEpochs.has(path) || !await autoSaveAllowed(bookSlug(path))) return;
    if(await cachedFile(cache,path) || pathEpochs.has(path)) return;
    const epoch=pathEpochs.get(path);
    const packed=CONFIG.packedTocs?.[path];
    const original=source && canonical(source)===path ? source : null;
    if(CONFIG.packedTocs && (packed || original)) {
      try {
        // Confirm the live page still exists before using a compressed or HTTP-cached copy.
        const current=await fetch(address(path),{method:'HEAD',cache:'no-store',signal});
        if(current.status===404 || current.status===410) {
          await withdrawFile(cache,path);
          return;
        }
        if(current.ok) {
          const response=packed ? await unpackFile(packed,'text/html; charset=utf-8',signal)
            : await fetch(original,{cache:'force-cache',signal});
          if(await matchesDigest(response,path)) {
            if(await storeFile(cache,path,response,epoch)) await notifyFileChange(path);
            return;
          }
        }
      } catch(_) {}
    }
    if(pathEpochs.get(path)===epoch && !isBlocked(path)) await networkFirst(address(path),path,cache,signal);
  })().finally(()=>pageWarmups.delete(path));
  pageWarmups.set(path,warmup);
  return warmup;
}
async function cacheOpenBook(cache,path,signal,source) {
  const toc='books/'+bookSlug(path)+'/index.html';
  await Promise.all([...new Set([toc,path])].map(entry=>cacheOpenedPage(cache,entry,signal,source)));
}
async function warmOpenBooks() {
  // The first navigation may finish loading before it has a controller.
  const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const paths=new Map(clients.filter(client=>client.url).map(client=>[canonical(client.url),client.url]).filter(([path])=>AUTO_PAGES.has(path)));
  if(!paths.size) return;
  const cache=await caches.open(NAME);
  const signal=AbortSignal.timeout(3500);
  await Promise.all([...paths].map(([path,source])=>cacheOpenBook(cache,path,signal,source)));
}
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET') return;
  const path=canonical(event.request.url);
  if(!path) return;
  const cache=caches.open(NAME);
  if(isPage(path)) {
    const online=cache.then(store=>networkFirst(event.request,path,store));
    event.waitUntil(online.then(async response=>{
      const toc='books/'+bookSlug(path)+'/index.html';
      if(event.request.mode==='navigate' && response.ok && path!==toc && AUTO_PAGES.has(path)) await cacheOpenedPage(await cache,toc);
    }).catch(()=>{}));
    event.respondWith(cache.then(store=>timelyResponse(online,store,path)));
  } else {
    event.respondWith(cache.then(store=>serveAsset(event.request,path,store)));
  }
  event.waitUntil(finishMigration());
});
function bookFiles(book) {
  if(!Object.prototype.hasOwnProperty.call(CONFIG.books,book)) throw Error('找不到可儲存的作品。');
  const own=CONFIG.books[book];
  return {
    pages:own.filter(path=>path.startsWith('books/') && path.endsWith('/index.html')),
    assets:Array.from(new Set(CONFIG.core.concat(own.filter(path=>!path.startsWith('books/')))))
  };
}
async function status(files) {
  const cache=await caches.open(NAME);
  const present=new Set((await cache.keys()).map(request=>request.url));
  const has=path=>present.has(address(path)) && !isBlocked(path);
  const count=files.pages.filter(has).length;
  const total=files.pages.length;
  const complete=total>0 && count===total && files.assets.every(has);
  return {complete,count,total,revision:CONFIG.revision};
}
function download(book,files,port) {
  if(removals.has(book)) throw Error('正在清除本書的離線副本，請稍後再試。');
  const running=jobs.get(book);
  if(running) {
    running.ports.add(port);
    if(running.progress) port.postMessage(running.progress);
    return running.result;
  }
  const job={ports:new Set([port])};
  job.result=(async()=>{
    const cache=await caches.open(NAME);
    await stageFiles(cache,new Map(files.assets.map(path=>[path,[]])));
    let count=0;
    await stageFiles(cache,new Map(files.pages.map(path=>[path,[]])),{onReady:()=>{
      job.progress={type:'progress',count:++count,total:files.pages.length};
      for(const listener of job.ports) listener.postMessage(job.progress);
    }});
    const result=await status(files);
    if(!result.complete) throw Error('部分資源未儲存成功。');
    if(!await autoSaveAllowed(book)) await (await caches.open(PREFERENCES)).delete(autoSavePreference(book));
    return result;
  })().finally(()=>jobs.delete(book));
  jobs.set(book,job);
  return job.result;
}
function removeBook(book) {
  if(jobs.has(book)) throw Error('本書正在儲存，請待儲存完成後再清除。');
  if(removals.has(book)) return removals.get(book);
  const shared=new Set(CONFIG.core.concat([...SHELF]));
  for(const [slug,files] of Object.entries(CONFIG.books)) {
    if(slug!==book) for(const path of files) shared.add(path);
  }
  const files=CONFIG.books[book].filter(path=>!shared.has(path));
  for(const path of files) {
    blocked.add(path);
    pathEpochs.set(path,(pathEpochs.get(path)||0)+1);
  }
  const remove=(async()=>{
    await (await caches.open(PREFERENCES)).put(autoSavePreference(book),new Response('1'));
    if(migration) await migration;
    await Promise.allSettled(files.map(path=>pendingWrites.get(path)));
    const cache=await caches.open(NAME);
    const previous=await previousCaches(await migrationNames(cache));
    let removed=false;
    for(const store of [cache,...previous]) {
      const results=await Promise.all(files.map(path=>store.delete(address(path))));
      if(results.some(Boolean)) removed=true;
    }
    return {removed};
  })().finally(()=>{
    for(const path of files) blocked.delete(path);
    removals.delete(book);
  });
  removals.set(book,remove);
  return remove;
}
self.addEventListener('message',event=>{
  const port=event.ports && event.ports[0];
  if(!port) return;
  const {type,book}=event.data || {};
  event.waitUntil((async()=>{
    let changed=false;
    try {
      if(type==='CACHE_OPEN_BOOK_PAGE') {
        const path=event.source?.url && canonical(event.source.url);
        if(path && AUTO_PAGES.has(path)) {
          const cache=await caches.open(NAME);
          await cacheOpenBook(cache,path,undefined,event.source.url);
        }
        port.postMessage({});
        return;
      }
      if(type!=='STATUS' && type!=='DOWNLOAD_BOOK' && type!=='DELETE_BOOK') throw Error('不支援的離線操作。');
      const files=bookFiles(book);
      if(type==='STATUS') {
        if(removals.has(book)) await removals.get(book).catch(()=>{});
        port.postMessage(await status(files));
      } else {
        changed=true;
        if(type==='DELETE_BOOK') {
          const removal=removeBook(book);
          await Promise.all([removal,notifyOfflineChange(book)]);
          port.postMessage(await removal);
        } else port.postMessage(await download(book,files,port));
      }
    } catch(error) {
      port.postMessage({error:error.message && /[\u4e00-\u9fff]/.test(error.message)?error.message:'儲存未完成，請檢查連線和可用空間後重試。'});
    } finally {
      if(changed) await notifyOfflineChange(book);
    }
  })());
});
