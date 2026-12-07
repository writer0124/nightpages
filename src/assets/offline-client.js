/* Opt-in whole-book offline storage, scoped to this static deployment. */
(function(){
'use strict';
var script=document.currentScript,base=script && script.src ? new URL('../',script.src) : null,registration=null,waiting=false;
if(!base || !('serviceWorker' in navigator))return;
function panels(){return Array.from(document.querySelectorAll('.offline-controls'));}
function text(panel,message){var el=panel.querySelector('.offline-status');if(el)el.textContent=message;}
function request(type,book,onProgress){return new Promise(function(resolve,reject){
 var worker=navigator.serviceWorker.controller || registration && registration.active;if(!worker){reject(Error('離線功能正在準備，請稍後再試。'));return;}
 var channel=new MessageChannel(),timeout=setTimeout(function(){channel.port1.close();reject(Error('儲存未完成，請稍後重試。'));},120000);
 channel.port1.onmessage=function(event){var data=event.data;if(data.type==='progress'){if(onProgress)onProgress(data);return;}clearTimeout(timeout);channel.port1.close();data.error?reject(Error(data.error)):resolve(data);};
 worker.postMessage({type:type,book:book},[channel.port2]);
});}
function refresh(){if(waiting)return;panels().forEach(function(panel){request('STATUS',panel.dataset.offlineBook).then(function(data){text(panel,data.complete?'已儲存整本，可離線閱讀。':data.count?'已儲存部分內容，可繼續下載。':'尚未儲存整本供離線閱讀。');}).catch(function(error){text(panel,error.message);});});}
navigator.serviceWorker.register(new URL('sw.js',base).href,{scope:base.pathname}).then(function(value){registration=value;return navigator.serviceWorker.ready;}).then(function(){refresh();}).catch(function(){if(navigator.serviceWorker.controller){refresh();return;}panels().forEach(function(panel){text(panel,'此瀏覽器目前無法啟用離線功能；仍可正常連線閱讀。');});});
navigator.serviceWorker.addEventListener('controllerchange',refresh);
document.addEventListener('click',function(event){var button=event.target.closest('[data-action="offline-save"]');if(!button)return;var panel=button.closest('.offline-controls');if(!panel)return;button.disabled=true;waiting=true;text(panel,'正在儲存，請保持此頁開啟。');request('DOWNLOAD_BOOK',panel.dataset.offlineBook,function(data){text(panel,'正在儲存作品…'+Math.round(data.count/data.total*100)+'%');}).then(function(){text(panel,'已儲存整本，可離線閱讀。');}).catch(function(error){text(panel,error.message+' 可再按一次繼續。');}).finally(function(){button.disabled=false;waiting=false;});});
window.NightPagesOffline={refresh:refresh};
})();
