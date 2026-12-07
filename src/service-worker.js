/* Generated allowlist: no manuscripts or arbitrary URLs are cached. */
'use strict';
const CONFIG=__NIGHT_PAGES_CONFIG__;
const BASE=self.registration.scope;
const PREFIX='night-pages:'+CONFIG.mode+':'+encodeURIComponent(BASE)+':';
const NAME=PREFIX+CONFIG.revision;
const META=new URL('__night_pages_metadata__',BASE).href;
const ALLOWED=new Set(Object.keys(CONFIG.digests));
const jobs=new Map();
function canonical(value){const url=new URL(value,BASE);if(url.origin!==new URL(BASE).origin || !url.href.startsWith(BASE))return null;let path=url.pathname.slice(new URL(BASE).pathname.length);if(path.endsWith('/') || !path)path+='index.html';return ALLOWED.has(path)?path:null;}
function address(path){return new URL(path,BASE).href;}
async function cacheFile(path,cache){const response=await fetch(address(path),{cache:'no-store'});if(response.status===404 || response.status===410){await cache.delete(address(path));throw Error('有頁面已更新或撤下，請連線重新開啟作品。');}if(!response.ok)throw Error('連線未完成，請重試。');await cache.put(address(path),response.clone());}
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(NAME);for(const path of CONFIG.core)await cacheFile(path,cache);await cache.put(META,new Response(JSON.stringify(CONFIG.digests)));await self.skipWaiting();})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
const cache=await caches.open(NAME);
for(const name of await caches.keys()){if(!name.startsWith(PREFIX) || name===NAME)continue;const old=await caches.open(name);const metadata=await old.match(META);let hashes={};try{hashes=metadata?await metadata.json():{};}catch(_){}
 for(const path of ALLOWED){if(hashes[path]!==CONFIG.digests[path] || await cache.match(address(path)))continue;const item=await old.match(address(path));if(item)try{await cache.put(address(path),item);}catch(_){} }
 await caches.delete(name);
}
await cache.put(META,new Response(JSON.stringify(CONFIG.digests)));await self.clients.claim();
for(const client of await self.clients.matchAll({type:'window'})){const path=canonical(client.url);if(path)try{await cacheFile(path,cache);}catch(_){} }
})()));
async function unavailable(){const cache=await caches.open(NAME);const fallback=await cache.match(address('offline.html'));let html=fallback?await fallback.text():'<h1>這一頁尚未儲存供離線閱讀</h1>';html=html.replace('__APP_BASE__',BASE);return new Response(html,{status:503,headers:{'Content-Type':'text/html; charset=utf-8'}});}
self.addEventListener('fetch',event=>{if(event.request.method!=='GET')return;const path=canonical(event.request.url);if(!path)return;
event.respondWith((async()=>{const cache=await caches.open(NAME);try{const response=await fetch(event.request);if(response.status===404 || response.status===410){await cache.delete(address(path));return response;}if(response.ok)try{await cache.put(address(path),response.clone());}catch(_){}return response;}catch(_){return await cache.match(address(path)) || (event.request.mode==='navigate'?await unavailable():new Response('',{status:503}));}})());});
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
