/* Local bookmarks contain stable identifiers and block hashes, never prose. */
(function(){
'use strict';
var PREFIX='night_pages_read_v1:',ENTRY='nightPagesReading',memory={},volatileKeys={},active=null,timer=0,armedUntil=0,programToken=0,layoutDepth=0,layoutAnchor=null,restoreToken=0,lastWidth=innerWidth,live=null;
var CHAPTER_EXIT='nightPagesChapterExit';
var view=null,viewFrame=0,dragPointer=null,warningShown=false,warningTimer=0,layoutRestore=null;
function intent(){var u=new URL(location.href),single=!!document.getElementById('preview-pages'),raw=single?(u.hash.slice(1)||'/'):u.pathname+u.search+u.hash,parts=new URL(raw,'https://reader.invalid/'),section=parts.hash.slice(1);return {single:single,route:parts.pathname,section:/^section-[1-6]$/.test(section)?section:'',start:parts.searchParams.get('start')==='1',resume:parts.searchParams.get('resume')==='1',key:u.origin+u.pathname+(single?'#'+parts.pathname:'')};}
function canonical(){var u=new URL(location.href),nav=intent();u.search='';u.hash='';if(nav.single && /^\/books\/[a-z0-9-]+(?:\/[a-z0-9-]+)?\/$/.test(nav.route))u.hash=nav.route;return u.href;}
window.NightPagesNavigation={intent:intent,canonicalURL:canonical};
function readStored(key){
  try{
    var raw=localStorage.getItem(PREFIX+key);
    return raw===null?null:JSON.parse(raw);
  }catch(_){return undefined;}
}
function get(key){
  if(volatileKeys[key])return memory[key]||null;
  var stored=readStored(key);
  return stored===undefined?memory[key]||null:stored;
}
function put(key,change){
  var stored=readStored(key);
  // Retry a failed write with its known state. An unreadable record must be merged from storage once it is readable again.
  var previous=stored===undefined||volatileKeys[key]==='write-failed'?memory[key]:stored;
  var value=change(previous);
  if(!value)return;
  memory[key]=value;
  if(stored===undefined){volatileKeys[key]='read-failed';return false;}
  try{localStorage.setItem(PREFIX+key,JSON.stringify(value));delete volatileKeys[key];return true;}
  catch(_){volatileKeys[key]='write-failed';return false;}
}
function validFraction(value){return typeof value==='number'&&isFinite(value)&&value>=0&&value<=1;}
function readingFields(raw){if(!raw||typeof raw!=='object')return {read:false,manualUnread:false};var result={read:raw.read===true,manualUnread:raw.manualUnread===true};if(typeof raw.updatedAt==='number')result.updatedAt=raw.updatedAt;if(raw.version===2)result.version=2;if(validFraction(raw.position))result.position=raw.position;if(validFraction(raw.fraction))result.fraction=raw.fraction;if(raw.locator&&Number.isInteger(raw.locator.index)&&raw.locator.index>=0&&/^[0-9a-f]{8}$/.test(raw.locator.hash||'')&&validFraction(raw.locator.offset))result.locator=raw.locator;if(raw.above&&validFraction(raw.above.ratio))result.above={ratio:raw.above.ratio};return result;}
function readState(book,ch){return readingFields(get(book+':'+ch));}
function hash(text){var result=2166136261;for(var c of text.replace(/\s+/g,' ').trim()){result^=c.codePointAt(0);result=Math.imul(result,16777619);}return (result>>>0).toString(16).padStart(8,'0');}
function reference(){return Math.max(0,active.header?active.header.getBoundingClientRect().bottom:0)+16;}
function indexBlocks(body, duplicate){
  var entries=[], visible=[], hashes=new Map(), total=0;
  body.querySelectorAll('p,h2,h3').forEach(function(block){
    var text=block.textContent.trim();
    if(!text || /^[＊*—\s]+$/.test(text) || !block.getBoundingClientRect().height)return;
    var entry={block:block,index:entries.length,hash:hash(text),before:total,length:Array.from(text.replace(/\s+/g,'')).length};
    entries.push(entry);
    if(!hashes.has(entry.hash))hashes.set(entry.hash,[]);
    hashes.get(entry.hash).push(entry);
    // Keep the source title's index for existing bookmarks while measuring the visible text flow.
    if(block!==duplicate){visible.push(entry);total+=entry.length;}
  });
  return {entries:entries,visible:visible,hashes:hashes,total:total};
}
function readingView(){
  var y=scrollY;
  if(view && view.owner===active && view.y===y && view.width===innerWidth && view.height===innerHeight)return view;
  var ref=reference(), rect=active.body.getBoundingClientRect(), entries=active.index.visible;
  var low=0, high=entries.length, candidateRect=null;
  if(rect.bottom>ref){
    while(low<high){
      var mid=(low+high)>>>1, blockRect=entries[mid].block.getBoundingClientRect();
      if(blockRect.bottom>ref){high=mid;candidateRect=blockRect;}
      else low=mid+1;
    }
  }else low=entries.length;
  view={owner:active,y:y,width:innerWidth,height:innerHeight,ref:ref,rect:rect,entry:entries[low],visibleIndex:low,blockRect:candidateRect};
  if(!viewFrame)viewFrame=requestAnimationFrame(function(){viewFrame=0;view=null;});
  return view;
}
function blockFraction(ref,rect){return Math.max(0,Math.min(1,(ref-rect.top)/Math.max(1,rect.height)));}
function chapterFraction(sample){
  if(!active.index.total || sample.rect.top>sample.ref)return 0;
  var entry=sample.entry;
  return entry?(entry.before+entry.length*blockFraction(sample.ref,sample.blockRect))/active.index.total:1;
}
function readingPercent(){
  if(!active || !active.index.total)return 0;
  if((layoutDepth || programToken) && Number.isFinite(active.percent))return active.percent;
  active.percent=Math.round(chapterFraction(readingView())*100);
  return active.percent;
}
function readingMetrics(){
  if(!active)return null;
  var sample=readingView();
  return {percent:readingPercent(),showRail:sample.rect.top<=sample.ref-16 && sample.rect.bottom>=sample.height*.72};
}
function capture(){
  if(!active)return {y:scrollY,plain:true};
  var sample=readingView(), rect=sample.rect, ref=sample.ref;
  var result={book:active.book,chapter:active.chapter,route:active.route,position:Math.max(0,Math.min(1,-rect.top/Math.max(1,rect.height))),fraction:chapterFraction(sample)};
  if(rect.top>ref){result.above={ratio:Math.max(0,Math.min(1,sample.y/Math.max(1,sample.y+rect.top)))};return result;}
  var entries=active.index.entries, entry=sample.entry||entries[entries.length-1];
  if(entry){
    var index=entry.index, blockRect=sample.blockRect||entry.block.getBoundingClientRect();
    result.locator={index:index,hash:entry.hash,before:entries[index-1]?.hash||'',after:entries[index+1]?.hash||'',offset:blockFraction(ref,blockRect)};
  }
  return result;
}
function characterBox(range,node,index){
  range.setStart(node,index);
  range.setEnd(node,index+1);
  return range.getBoundingClientRect();
}
function textPosition(block,referenceLine,character){
  var walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT), range=document.createRange(), offset=0;
  for(var node=walker.nextNode();node;node=walker.nextNode()){
    var length=node.length;
    if(!length)continue;
    if(character!==undefined){
      if(character<offset+length)return characterBox(range,node,character-offset);
    }else if(node.data.trim()){
      range.selectNodeContents(node);
      if(range.getBoundingClientRect().bottom>referenceLine){
        var first=0,last=length;
        while(first<last){
          var middle=(first+last)>>>1;
          var box=characterBox(range,node,middle);
          if(box.bottom>referenceLine)last=middle;
          else first=middle+1;
        }
        while(first<length){
          var candidate=characterBox(range,node,first);
          if(candidate.width&&candidate.height)return {character:offset+first,top:candidate.top};
          first++;
        }
      }
    }
    offset+=length;
  }
  return null;
}
function captureLayout(){
  if(layoutRestore?.owner===active && layoutRestore.token===restoreToken)return layoutRestore.snapshot;
  var snapshot=capture();
  if(!active || snapshot.above)return snapshot;
  var sample=readingView(), threshold=sample.ref-15;
  var visible=active.index.visible, index=sample.visibleIndex;
  while(index>0&&visible[index-1].block.getBoundingClientRect().bottom>threshold)index--;
  for(;index<visible.length;index++){
    var entry=visible[index];
    var anchor=textPosition(entry.block,threshold);
    if(!anchor)continue;
    snapshot.line={index:entry.index,hash:entry.hash,character:anchor.character,gap:anchor.top-sample.ref};
    break;
  }
  return snapshot;
}
function target(snapshot){if(!active||snapshot.book&&snapshot.book!==active.book||snapshot.chapter&&snapshot.chapter!==active.chapter)return null;var rect=active.body.getBoundingClientRect();if(snapshot.above&&validFraction(snapshot.above.ratio))return snapshot.above.ratio*(scrollY+rect.top);
var line=snapshot.line,entry=line&&active.index.entries[line.index];
if(entry&&entry.hash===line.hash){
  var anchor=textPosition(entry.block,null,line.character);
  if(anchor?.height)return scrollY+anchor.top-reference()-line.gap;
}
var locator=snapshot.locator,entries=active.index.entries,chosen=null,bestScore=-1,bestDistance=Infinity;
if(locator){
  (active.index.hashes.get(locator.hash)||[]).forEach(function(entry){
    var index=entry.index,score=Number(index===locator.index),distance=Math.abs(index-locator.index);
    if(entries[index-1]?.hash===locator.before)score+=4;
    if(entries[index+1]?.hash===locator.after)score+=4;
    if(score>bestScore || score===bestScore && distance<bestDistance){chosen=entry;bestScore=score;bestDistance=distance;}
  });
}
if(chosen){var r=chosen.block.getBoundingClientRect();return scrollY+r.top+locator.offset*r.height-reference();}if(validFraction(snapshot.position))return scrollY+rect.top+snapshot.position*rect.height;return null;}
function instant(y){var old=document.documentElement.style.scrollBehavior;document.documentElement.style.scrollBehavior='auto';window.scrollTo(0,Math.max(0,y));document.documentElement.style.scrollBehavior=old;}
function focusReadingBlock(){
  if(!active)return;
  var block=readingView().entry?.block;
  if(!block)return;
  block.setAttribute('tabindex','-1');
  block.focus({preventScroll:true});
}
function restore(snapshot,focusReading){
  save();
  armedUntil=0;
  var token=++restoreToken, owner=active, count=0, last=null, stable=0, commanded=null;
  programToken=token;
  layoutRestore=snapshot?.line?{snapshot:snapshot,owner:owner,token:token}:null;
  function place(y){instant(y);commanded=scrollY;}
  function viewportMoved(){
    var maximum=Math.max(0,document.documentElement.scrollHeight-innerHeight);
    return commanded!==null && Math.abs(scrollY-Math.min(commanded,maximum))>1;
  }
  function finish(moveFocus){
    if(token!==restoreToken||owner!==active)return;
    if(programToken===token)programToken=0;
    layoutRestore=null;
    live=capture();
    if(moveFocus&&focusReading)focusReadingBlock();
    window.NightPagesFolio?.update();
  }
  function destination(){return snapshot?.plain?snapshot.y:snapshot?target(snapshot):null;}
  var initial=destination();
  if(initial===null||initial===undefined){finish(false);return;}
  place(initial);
  function tick(){
    if(token!==restoreToken||owner!==active)return;
    if(viewportMoved()){finish(false);return;}
    var y=destination();
    if(y===null||y===undefined){finish(false);return;}
    stable=last!==null&&Math.abs(y-last)<.5?stable+1:0;
    last=y;
    if((stable>=2&&document.fonts?.status!=='loading')||++count>24){
      place(y);
      requestAnimationFrame(function(){finish(!viewportMoved());});
      return;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
function saveEntry(snapshot){
  if(!active||active.cleared&&!active.pending||intent().key!==active.route||!history.replaceState)return;
  var old=history.state&&typeof history.state==='object'?history.state:{};
  // During pagehide WebKit can expose state from the entry it is returning to.
  if(old[CHAPTER_EXIT]?.href&&old[CHAPTER_EXIT].href!==location.href)return;
  var next=Object.assign({},old);
  next[ENTRY]={route:active.route,book:active.book,chapter:active.chapter,snapshot:snapshot||layoutAnchor||live||capture()};
  try{history.replaceState(next,'');}catch(_){}
}
function storeChapterExit(position){
  var state=Object.assign({},history.state);
  if(position)state[CHAPTER_EXIT]=position;
  else delete state[CHAPTER_EXIT];
  try{history.replaceState(state,'');}catch(_){}
}
function noteStorage(stored){
  var message='閱讀進度未能儲存。關閉或重新開啟後可能遺失。';
  var alert=document.getElementById('reader-storage-alert');
  if(!alert)return;
  if(stored===false && !warningShown){
    warningShown=true;
    alert.textContent=message;
    clearTimeout(warningTimer);
    warningTimer=setTimeout(function(){alert.textContent='';},6500);
  }else if(stored===true && !Object.keys(volatileKeys).length){
    warningShown=false;
    clearTimeout(warningTimer);
    alert.textContent='';
  }
}
function resumeHref(base,ch){if(base.indexOf('#/')===0)return base+ch+'/?resume=1';var u=new URL(base,location.href);u.pathname=u.pathname.replace(/index\.html$/,'')+ch+'/index.html';u.search='?resume=1';u.hash='';return u.href;}
function updateHomeReading(){var hero=document.getElementById('last-read-hero');if(!hero)return;var chosen=null;document.querySelectorAll('.home-reading-candidate').forEach(function(candidate){var book=candidate.dataset.book,last=get('last:'+book),chapters={};try{chapters=JSON.parse(candidate.dataset.chapters||'{}');}catch(_){return;}if(!last||typeof last.chapter!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(last.chapter)||typeof last.updatedAt!=='number'||!isFinite(last.updatedAt)||last.updatedAt<0)return;var restricted=candidate.dataset.restricted==='true';if(restricted||!Object.prototype.hasOwnProperty.call(chapters,last.chapter))return;if(!chosen||last.updatedAt>chosen.last.updatedAt||last.updatedAt===chosen.last.updatedAt&&book<chosen.book)chosen={candidate:candidate,book:book,last:last,chapters:chapters,restricted:restricted};});
// Older cached homepages replace their heading with a full reading panel.
var heading=document.querySelector('[data-home-heading]');
if(heading && heading.id!=='shelf-heading')heading.hidden=!!chosen;
hero.hidden=!chosen;
hero.innerHTML=chosen?chosen.candidate.innerHTML:'';
if(!chosen)return;
var link=hero.querySelector('.home-resume-link'), chapter=hero.querySelector('.home-last-chapter');
if(chapter)chapter.textContent='上次讀到：'+chosen.chapters[chosen.last.chapter];
if(link){
  link.setAttribute('href',resumeHref(link.getAttribute('href'),chosen.last.chapter));
  link.setAttribute('aria-label',link.getAttribute('aria-label')+'，'+chosen.chapters[chosen.last.chapter]);
}}
function updateUI(){var lastByBook={},stamp=document.getElementById('chapter-bookmark-stamp');document.querySelectorAll('.chapter-item[data-book][data-chapter]').forEach(function(row){var state=readState(row.dataset.book,row.dataset.chapter),badge=row.querySelector('.read-badge'),last=get('last:'+row.dataset.book),current=!!(last&&last.chapter===row.dataset.chapter),marker=row.querySelector('.last-read-badge');if(badge)badge.hidden=!state.read;if(marker){marker.hidden=!current;if(current&&stamp&&!marker.firstElementChild)marker.prepend(stamp.content.cloneNode(true));else if(!current)marker.firstElementChild?.remove();}row.classList.toggle('chapter-item--last-read',current);if(current){var title=row.dataset.displayTitle||row.querySelector('.chapter-title')?.textContent,link=row.querySelector('a');if(title&&link)lastByBook[row.dataset.book]={title:title,restricted:row.dataset.restricted==='true',href:resumeHref(link.getAttribute('href').indexOf('#/')===0?link.getAttribute('href').replace(/[^/]+\/$/,''):link.getAttribute('href').replace(/[^/]+\/index\.html$/,''),row.dataset.chapter)};}});
var library=window.NightPagesLibrary;
if(!library)updateHomeReading();
document.querySelectorAll('.continue-reading').forEach(function(link){if(library?.handlesBook?.(link.dataset.book))return;var last=get('last:'+link.dataset.book),allowed=[];try{allowed=JSON.parse(link.dataset.chapters||'[]');}catch(_){}link.hidden=!(last&&allowed.indexOf(last.chapter)>=0);if(link.hidden)return;var original=link.dataset.originalHref||link.getAttribute('href');link.dataset.originalHref=original;link.setAttribute('href',resumeHref(original,last.chapter));});
var detail=document.querySelector('.book-reading-link');
if(detail){
  var first=detail.dataset.firstHref||detail.getAttribute('href');
  detail.dataset.firstHref=first;
  if(!library?.handlesBook?.(detail.dataset.book)){
    var recent=lastByBook[detail.dataset.book];
    if(recent&&detail.dataset.ordinaryOnly==='true'&&recent.restricted)recent=null;
    detail.setAttribute('href',recent?recent.href:first);
    detail.textContent=recent?'繼續閱讀':'開始閱讀';
    var note=document.querySelector('.book-resume-note');
    if(note){note.hidden=!recent;note.textContent=recent?'上次讀到：'+recent.title:'';}
  }
}
var toc=document.querySelector('.last-read-note');if(toc){var item=lastByBook[toc.dataset.book];toc.hidden=!item;if(item){toc.textContent='上次讀到：';var a=document.createElement('a');a.textContent=item.title;a.href=item.href;toc.appendChild(a);}}
if(active){
  var state=readState(active.book,active.chapter);
  var failed=!!(volatileKeys[active.book+':'+active.chapter]||volatileKeys['last:'+active.book]);
  var button=document.querySelector('[data-action="toggle-read"]');
  var status=document.querySelector('.reading-state-status');
  var warning=document.querySelector('.reader-progress-warning');
  var saved=Number.isFinite(state.updatedAt)||validFraction(state.position);
  var label=failed?'儲存失敗':state.read?'已讀':state.manualUnread?'已標為未讀':saved?'已儲存':'尚未儲存';
  if(button)button.textContent=state.read?'標為未讀':'標為已讀';
  if(status && status.textContent!==label)status.textContent=label;
  if(warning)warning.hidden=!failed;
}
library?.refreshReading?.();}
function save(){
  clearTimeout(timer);
  if(!active?.pending)return;
  var snapshot=active.pending, updatedAt=Date.now();
  var ok=put(active.book+':'+active.chapter,function(previous){
    var value=readingFields(previous);
    value.position=snapshot.position;
    value.fraction=snapshot.fraction;
    delete value.locator;
    delete value.above;
    if(snapshot.locator)value.locator=snapshot.locator;
    if(snapshot.above)value.above=snapshot.above;
    value.version=2;
    value.updatedAt=updatedAt;
    return value;
  });
  var lastKey='last:'+active.book;
  var last={chapter:active.chapter,updatedAt:updatedAt};
  if(ok)ok=put(lastKey,function(){return last;});
  else{memory[lastKey]=last;volatileKeys[lastKey]='unsaved';}
  saveEntry(snapshot);
  active.pending=null;
  updateUI();
  noteStorage(ok);
}
function setRead(read,manual){
  if(!active)return;
  var ok=put(active.book+':'+active.chapter,function(previous){
    var value=readingFields(previous);
    if(!manual&&(value.manualUnread||value.read===read))return;
    value.read=read;
    value.manualUnread=manual&&!read;
    return value;
  });
  if(ok===undefined)return;
  updateUI();
  noteStorage(ok);
}
function afterRender(options){
  options=options||{};active=null;armedUntil=0;
  var article=document.querySelector('.reader-article[data-book][data-chapter]'),body=document.querySelector('.reader-body');
  var focusRestored=false;
  if(article&&body){
    var duplicate=article.classList.contains('reader-article--source-title') && body.firstElementChild;
    if(duplicate)duplicate.inert=true;
    var nav=intent(), saved=readState(article.dataset.book,article.dataset.chapter);
    active={book:article.dataset.book,chapter:article.dataset.chapter,body:body,route:nav.key,pending:null,
      header:document.querySelector('.site-header'),index:indexBlocks(body,duplicate)};
    // Lay out the bookmark return control before measuring the restored paragraph.
    window.NightPagesFolio?.refresh();
    var entry=history.state&&history.state[ENTRY], requested=null, stored;
    var hasEntry=entry&&entry.route===active.route&&entry.book===active.book&&entry.chapter===active.chapter
      && get(active.book+':'+active.chapter);
    var retained=options.restoreReader;
    var exit=history.state?.[CHAPTER_EXIT];
    var traversed=options.navigate||options.keepBrowserPosition||retained||
      (options.initial&&performance.getEntriesByType('navigation')[0]?.type==='back_forward');
    if(traversed&&exit?.href===location.href&&Number.isFinite(exit.y)){
      if(history.scrollRestoration==='auto'){
        // Native restoration can run after page scripts and replace this history position.
        history.scrollRestoration='manual';
        var useNativeAgain=function(){requestAnimationFrame(function(){
          if(location.href===exit.href)history.scrollRestoration='auto';
        });};
        if(options.initial)addEventListener('pageshow',useNativeAgain,{once:true});
        else useNativeAgain();
      }
      storeChapterExit(null);
      requested={plain:true,y:exit.y};
      focusRestored=true;
    }
    else if(options.keepBrowserPosition){}
    else if(retained?.route===active.route && retained.book===active.book && retained.chapter===active.chapter){requested=retained;}
    else if(options.navigate&&hasEntry){requested=entry.snapshot;focusRestored=!!requested;}
    else if(nav.section){}
    else if(nav.start){requested={plain:true,y:0};}
    else if(nav.resume&&(validFraction(saved.position)||saved.locator||saved.above)){
      requested=Object.assign({book:active.book,chapter:active.chapter},saved);
      stored=put('last:'+active.book,function(){return {chapter:active.chapter,updatedAt:Date.now()};});
      focusRestored=true;
    }else if(hasEntry){requested=entry.snapshot;}
    else requested={plain:true,y:0};
    if(requested)restore(requested,focusRestored&&!requested.plain);
    else live=capture();
    noteStorage(stored);
  }else{live={plain:true,y:scrollY};window.NightPagesFolio?.refresh();}
  updateUI();
  return focusRestored;
}
function beforeRender(){save();active=null;dragPointer=null;layoutRestore=null;armedUntil=0;restoreToken++;programToken=0;}
function ownsPagingKeys(element, space){
  if(!element?.closest)return false;
  if(element.isContentEditable || element.closest('input,select,textarea,audio,video,dialog,[role="textbox"],[role="slider"],[role="combobox"],[role="listbox"],[role="tab"],[role="menuitem"],.speech-toolbar'))return true;
  return space && !!element.closest('button,summary,[role="button"],[role="switch"],[role="checkbox"],[role="radio"]');
}
function readingModalOpen(){
  if(document.querySelector('dialog[open]'))return true;
  return !!document.querySelector('.reader-location[open]')?.offsetWidth;
}
function input(event){
  if(event.isTrusted===false || layoutDepth || readingModalOpen())return;
  if(event.type==='keydown' && event.key==='Tab'){armedUntil=0;return;}
  if(event.type==='keydown' && (!/^(?:PageDown|PageUp|ArrowDown|ArrowUp|End|Home| |Spacebar)$/.test(event.key) || ownsPagingKeys(event.target,event.key===' '||event.key==='Spacebar')))return;
  restoreToken++;
  programToken=0;
  armedUntil=Date.now()+1800;
}
['wheel','touchmove','keydown'].forEach(function(type){document.addEventListener(type,input,{passive:true});});

function beginPointerScroll(event){
  if(!active || !event.isTrusted || layoutDepth || readingModalOpen() || event.pointerType!=='mouse' || !(event.buttons&1))return;
  var gutter=document.documentElement.clientWidth<innerWidth && event.clientX>=document.documentElement.clientWidth;
  var selectsText=event.type==='pointerdown' && active.body.contains(event.target) && !event.target.closest('a,button,input,select,textarea');
  if(!gutter && !selectsText)return;
  dragPointer=event.pointerId;
  input(event);
}
function endPointerScroll(event){
  if(event.type==='blur' && event.target!==window)return;
  if(dragPointer===null || (event.type!=='blur'&&dragPointer!==event.pointerId))return;
  dragPointer=null;
  armedUntil=Date.now()+220;
}
['pointerdown','pointermove'].forEach(function(type){addEventListener(type,beginPointerScroll,{passive:true,capture:true});});
['pointerup','pointercancel','blur'].forEach(function(type){addEventListener(type,endPointerScroll,{passive:true,capture:true});});

function pageEdgeLine(top,bottom,down){
  var entries=active.index.visible;
  var low=0,high=entries.length;
  var edge=down?bottom:top;
  while(low<high){
    var mid=(low+high)>>>1;
    var rect=entries[mid].block.getBoundingClientRect();
    if((down?rect.top:rect.bottom)<edge)low=mid+1;
    else high=mid;
  }
  // A tall, wrapped paragraph stays one indexed block. Range rects expose its rendered lines.
  var index=down?low-1:low;
  var direction=down?-1:1;
  var range=document.createRange();
  for(;index>=0&&index<entries.length;index+=direction){
    var entry=entries[index];
    var bounds=entry.block.getBoundingClientRect();
    if(down?bounds.bottom<=top:bounds.top>=bottom)break;
    range.selectNodeContents(entry.block);
    var rects=Array.from(range.getClientRects()).filter(function(rect){return rect.width>0 && rect.height>0;});
    rects.sort(function(a,b){return a.top-b.top;});
    var lines=[];
    rects.forEach(function(rect){
      var row=lines[lines.length-1];
      if(row && row.bottom>rect.top)row.bottom=Math.max(row.bottom,rect.bottom);
      else lines.push({top:rect.top,bottom:rect.bottom});
    });
    if(down)lines.reverse();
    var visible=lines.find(function(line){return line.top>=top && line.bottom<=bottom;});
    if(visible)return visible;
  }
  return null;
}

function pageDestination(down,step,layout){
  var y=scrollY, paging=active.paging;
  if(!paging || paging.layout!==layout || Math.abs(paging.positions[paging.index]-y)>1){
    paging={layout:layout,positions:[y],index:0};
    active.paging=paging;
  }
  // An immediate reverse turn shares exactly the same visible line as the outward turn.
  var nextIndex=paging.index+(down?1:-1);
  if(paging.positions[nextIndex]!==undefined){
    paging.index=nextIndex;
    return paging.positions[nextIndex];
  }
  var limit=document.documentElement.scrollHeight-innerHeight;
  var next=Math.max(0,Math.min(limit,y+(down?step:-step)));
  if(next===y)return y;
  if(down){paging.positions.push(next);paging.index=nextIndex;}
  else paging.positions.unshift(next);
  return next;
}

document.addEventListener('keydown',function(event){
  if(!active || layoutDepth || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey)return;
  var space=event.key===' ' || event.key==='Spacebar';
  if(!space && (event.shiftKey || (event.key!=='PageDown' && event.key!=='PageUp')))return;
  if(ownsPagingKeys(event.target,space) || readingModalOpen() || getSelection()?.isCollapsed===false)return;
  var body=active.body, rect=body.getBoundingClientRect();
  var screen=window.visualViewport;
  var top=Math.max(screen?.offsetTop||0,active.header?.getBoundingClientRect().bottom||0)+1;
  var bottom=Math.min(innerHeight,(screen?.offsetTop||0)+(screen?.height||innerHeight))-1;
  var toolbar=document.querySelector('.speech-toolbar:not([hidden])');
  if(toolbar)bottom=Math.min(bottom,toolbar.getBoundingClientRect().top-1);
  var warning=document.querySelector('.reader-storage-alert:not(:empty)');
  if(warning)top=Math.max(top,warning.getBoundingClientRect().bottom+1);
  if(rect.bottom<=top || rect.top>=bottom || bottom<=top)return;
  var down=space?!event.shiftKey:event.key==='PageDown';
  var anchor=pageEdgeLine(top,bottom,down);
  var style=getComputedStyle(body);
  var line=parseFloat(style.lineHeight) || 32;
  var available=bottom-top;
  var reserve=anchor?(down?anchor.top-top:bottom-anchor.bottom):available/2;
  var step=Math.max(1,Math.floor(Math.min(available-line-14,reserve)));
  event.preventDefault();
  armedUntil=Date.now()+1800;
  var layout=[top,bottom,rect.width,rect.height,style.fontFamily,style.fontSize,line].join(' ');
  instant(pageDestination(down,step,layout));
});
addEventListener('scroll',function(){
  if(!active || layoutDepth || programToken || (dragPointer===null && Date.now()>armedUntil))return;
  live=capture();
  active.pending=live;
  saveEntry(live);
  clearTimeout(timer);
  timer=setTimeout(save,220);
  var rect=readingView().rect;
  if(rect.bottom<=innerHeight+12&&rect.top<0)setRead(true,false);
},{passive:true});
document.addEventListener('click',function(event){
  var link=event.target.closest('a');
  if(!link)return;
  save();armedUntil=0;restoreToken++;programToken=0;
  // A focus jump to the next link is a history position, not a reading bookmark.
  if(active&&!intent().section&&event.isTrusted&&!event.defaultPrevented&&!event.button&&
     !event.detail&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&
     link===document.activeElement&&link.matches('.next-chapter-callout a[href], .next-chapter-continuation[href], .chapter-nav__next[href]')){
    storeChapterExit({href:location.href,y:scrollY});
  }
},true);
document.addEventListener('click',function(event){var button=event.target.closest('[data-action="toggle-read"]');if(button&&active)setRead(!readState(active.book,active.chapter).read,true);});
document.addEventListener('visibilitychange',function(){if(document.hidden)save();});addEventListener('pagehide',function(){save();saveEntry();restoreToken++;});
addEventListener('storage',function(event){
  if(event.key&&event.key.indexOf(PREFIX)===0){
    var key=event.key.slice(PREFIX.length);
    if(event.newValue===null||!volatileKeys[key])delete memory[key];
    if(event.newValue===null){
      delete volatileKeys[key];
      if(active&&(key==='last:'+active.book||key===active.book+':'+active.chapter))discardActiveProgress();
    }
  }
  updateUI();
});
addEventListener('pageshow',updateUI);
addEventListener('resize',function(){
  if(Math.abs(innerWidth-lastWidth)<1)return;
  lastWidth=innerWidth;
  view=null;
  if(!layoutDepth&&live)restore(active?.pending||live);
});
function bookKeys(book){
  var accepts=function(key){return key==='last:'+book||key.indexOf(book+':')===0;};
  var keys=new Set(Object.keys(memory).filter(accepts).concat(Object.keys(volatileKeys).filter(accepts)));
  var accessible=true;
  try {
    for(var i=0;i<localStorage.length;i++){
      var key=localStorage.key(i);
      if(key&&key.indexOf(PREFIX)===0&&accepts(key.slice(PREFIX.length)))keys.add(key.slice(PREFIX.length));
    }
  } catch(_){accessible=false;}
  return {keys:keys,accessible:accessible};
}
function discardActiveProgress(){
  clearTimeout(timer);
  dragPointer=null;
  armedUntil=0;
  restoreToken++;
  programToken=0;
  active.pending=null;
  active.cleared=true;
  live=null;
}
function clearBook(book){
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(book))return false;
  var files=bookKeys(book),ok=files.accessible;
  files.keys.forEach(function(key){
    delete memory[key];
    delete volatileKeys[key];
    try{localStorage.removeItem(PREFIX+key);}catch(_){ok=false;}
  });
  if(active&&active.book===book)discardActiveProgress();
  var current=history.state;
  if(current&&current[ENTRY]&&current[ENTRY].book===book){
    var next=Object.assign({},current);
    delete next[ENTRY];
    try{history.replaceState(next,'');}catch(_){ok=false;}
  }
  updateUI();
  if(ok)noteStorage(true);
  return ok;
}
function bookmark(){
  if(!active)return null;
  var saved=readState(active.book,active.chapter);
  return saved.locator||saved.position>0?saved:null;
}
window.NightPagesProgress={beforeRender:beforeRender,afterRender:afterRender,completeAudio:function(){setRead(true,false);},save:save,captureLive:capture,captureLayout:captureLayout,restoreLive:restore,suspendLayout:function(snapshot){save();if(!layoutDepth)layoutAnchor=snapshot||capture();layoutDepth++;armedUntil=0;restoreToken++;programToken=0;},updateLayoutAnchor:function(snapshot){if(layoutDepth)layoutAnchor=snapshot;},resumeLayout:function(snapshot){view=null;layoutDepth=Math.max(0,layoutDepth-1);if(!layoutDepth)layoutAnchor=null;if(snapshot)restore(snapshot);},refresh:updateUI,prepareNavigation:function(){save();armedUntil=0;restoreToken++;programToken=0;},
  hasBookmark:function(){return !!bookmark();},
  restoreBookmark:function(){
    var saved=bookmark();
    if(!saved)return false;
    armedUntil=0;
    restore(saved,true);
    return true;
  },
  syncPosition:function(){live=capture();saveEntry();},
  scrollForFocus:function(y){save();armedUntil=0;dragPointer=null;restoreToken++;programToken=0;instant(y);},
  hasBook:function(book){return bookKeys(book).keys.size>0;},
  clearBook:clearBook,
  readingPercent:readingPercent,
  readingMetrics:readingMetrics
};
})();
