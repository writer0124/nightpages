/* 夜行紙頁：多頁與單檔預覽共用操作。 */
(function () {
  'use strict';
  var FONT_ORDER = ['normal', 'large', 'xlarge'];
  var memory = {theme: 'light', font: 'normal'};
  var storageAvailable = true;
  function get(key) {
    if (!storageAvailable) return memory[key];
    try {
      var value = localStorage.getItem('paper_shelf_' + key + '_v1');
      if (value) memory[key] = value;
      return memory[key];
    } catch (_) { storageAvailable = false; return memory[key]; }
  }
  function set(key, value) {
    memory[key] = value;
    if (storageAvailable) {
      try { localStorage.setItem('paper_shelf_' + key + '_v1', value); } catch (_) { storageAvailable = false; }
    }
  }
  var preferencesOpen=false,preferencesReturn=null,preferencesBefore=null,panelUserUntil=0;
  function prefs() {
    var api=window.NightPagesPrefs;if(!api)return;var values=api.get();
    document.querySelectorAll('[data-action="toggle-theme"]').forEach(function(button){button.textContent=values.effectiveTheme==='dark'?'日間':'夜間';button.setAttribute('aria-pressed',String(values.effectiveTheme==='dark'));});
    document.querySelectorAll('[data-pref]').forEach(function(field){field.value=String(values[field.dataset.pref]);});
    var status=document.querySelector('.preferences-status');if(status)status.textContent=values.persistent?'關閉設定後返回原閱讀位置。':'本機儲存不可用；設定暫時在本頁有效。';
  }
  function openPreferences(){var panel=document.getElementById('reading-preferences'),progress=window.NightPagesProgress;if(!panel||preferencesOpen)return;if(progress){progress.save();preferencesReturn=progress.captureLive();progress.suspendLayout(preferencesReturn);}else preferencesReturn={plain:true,y:scrollY};preferencesOpen=true;panel.hidden=false;var entry=document.getElementById('preferences-toggle');if(entry)entry.setAttribute('aria-expanded','true');prefs();panel.focus({preventScroll:true});var oldScroll=document.documentElement.style.scrollBehavior;document.documentElement.style.scrollBehavior='auto';panel.scrollIntoView({block:'start',behavior:'auto'});document.documentElement.style.scrollBehavior=oldScroll;}

  function closePreferences(restore){if(!preferencesOpen)return;var panel=document.getElementById('reading-preferences');preferencesOpen=false;if(panel)panel.hidden=true;var entry=document.getElementById('preferences-toggle');if(entry){entry.setAttribute('aria-expanded','false');if(restore)entry.focus({preventScroll:true});}if(window.NightPagesProgress)window.NightPagesProgress.resumeLayout(restore?preferencesReturn:null);else if(restore&&preferencesReturn)window.scrollTo(0,preferencesReturn.y||0);preferencesReturn=null;}
  if(window.NightPagesPrefs)window.NightPagesPrefs.subscribe(function(event){var progress=window.NightPagesProgress;if(event.phase==='before'&&!preferencesOpen&&progress){preferencesBefore=progress.captureLive();progress.suspendLayout(preferencesBefore);}if(event.phase==='after'){prefs();measureBookSynopsis();if(!preferencesOpen&&progress){progress.resumeLayout(preferencesBefore);preferencesBefore=null;}}});
  document.addEventListener('change',function(event){var field=event.target;if(field.dataset&&field.dataset.pref&&window.NightPagesPrefs){var change={};change[field.dataset.pref]=/^(size|leading)$/.test(field.dataset.pref)?Number(field.value):field.value;window.NightPagesPrefs.set(change);}});
  document.addEventListener('keydown',function(event){if(event.key==='Escape'&&preferencesOpen){event.preventDefault();closePreferences(true);}});
  ['wheel','touchmove','keydown'].forEach(function(type){document.addEventListener(type,function(event){if(preferencesOpen&&event.isTrusted!==false&&!(event.target.closest&&event.target.closest('#reading-preferences')))panelUserUntil=Date.now()+1800;},{passive:true});});
  addEventListener('scroll',function(){if(!preferencesOpen||Date.now()>panelUserUntil)return;var body=document.querySelector('.reader-body');if(body&&body.getBoundingClientRect().top<innerHeight){preferencesReturn=window.NightPagesProgress.captureLive();window.NightPagesProgress.updateLayoutAnchor(preferencesReturn);}else if(!body)preferencesReturn={plain:true,y:scrollY};},{passive:true});

  function toast(message) {
    var el = document.getElementById('app-toast');
    el.textContent = message;
    el.classList.add('toast--visible');
    clearTimeout(el.timer);
    el.timer = setTimeout(function () { el.classList.remove('toast--visible'); }, 2500);
  }
  function fallbackCopy(value) {
    var field = document.createElement('textarea');
    field.value = value;
    field.setAttribute('aria-label', '本章連結，請手動複製');
    field.className = 'copy-fallback';
    document.querySelector('.share-row').appendChild(field);
    field.focus();
    field.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (_) {}
    if (copied) { field.remove(); toast('已複製本章固定連結'); }
    else { toast('請在連結欄長按或按 Ctrl/Cmd+C 複製'); }
  }
  function copyLink() {
    var value = window.NightPagesNavigation?window.NightPagesNavigation.canonicalURL():location.href;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () { toast('已複製本章固定連結'); }, function () { fallbackCopy(value); });
    } else { fallbackCopy(value); }
  }
  function progress() {
    var bar = document.getElementById('reading-progress');
    if (!bar) return;
    if (!document.querySelector('.reader-body')) { bar.style.width = '0%'; return; }
    var max = document.documentElement.scrollHeight - innerHeight;
    bar.style.width = (max > 0 ? Math.max(0, Math.min(100, scrollY / max * 100)) : 100) + '%';
  }
  var synopsisObserver = null;
  var synopsisText = null;
  var synopsisButton = null;
  function measureBookSynopsis() {
    if (!synopsisText || !synopsisButton) return;
    var lineHeight = parseFloat(getComputedStyle(synopsisText).lineHeight);
    var overflow = synopsisText.scrollHeight > lineHeight * 2 + 1;
    synopsisButton.hidden = !overflow;
    if (!overflow) synopsisButton.setAttribute('aria-expanded', 'false');
    synopsisButton.textContent = synopsisButton.getAttribute('aria-expanded') === 'true' ? '收起' : '展開';
    synopsisText.classList.toggle('book-story-text--collapsed', overflow && synopsisButton.getAttribute('aria-expanded') !== 'true');
  }
  function initBookSynopsis() {
    if (synopsisObserver) synopsisObserver.disconnect();
    synopsisObserver = null;
    synopsisText = document.getElementById('book-story-text');
    synopsisButton = document.getElementById('book-story-toggle');
    if (!synopsisText || !synopsisButton) return;
    synopsisButton.onclick = function () {
      var expanded = this.getAttribute('aria-expanded') !== 'true';
      this.setAttribute('aria-expanded', String(expanded));
      this.textContent = expanded ? '收起' : '展開';
      synopsisText.classList.toggle('book-story-text--collapsed', !expanded);
    };
    measureBookSynopsis();
    if (window.ResizeObserver) {
      synopsisObserver = new ResizeObserver(measureBookSynopsis);
      synopsisObserver.observe(synopsisText);
    }
  }
  function initToc() {
    initBookSynopsis();
    var list = document.getElementById('chapter-list');
    if (!list) return;
    var input = document.getElementById('toc-search');
    var toggle = document.getElementById('toc-search-toggle');
    var panel = document.getElementById('toc-search-panel');
    var items = Array.from(list.querySelectorAll('.chapter-item'));
    var headings = Array.from(list.querySelectorAll('.chapter-volume-heading'));
    var empty = document.getElementById('toc-empty');
    function update() {
      var query = input ? input.value.trim().toLowerCase() : '';
      var numeric = /^\d+$/.test(query);
      var count = 0;
      items.forEach(function (row) {
        var matches = !query || (numeric ? row.dataset.order !== '' && Number(row.dataset.order) === Number(query) : row.dataset.title.toLowerCase().includes(query));
        row.hidden = !matches;
        if (matches) count++;
      });
      headings.forEach(function (heading) {
        heading.hidden = !items.some(function (row) { return !row.hidden && (heading.dataset.group ? row.dataset.group === heading.dataset.group : row.dataset.volume === heading.dataset.volume); });
      });
      var ageHeading = list.querySelector('.chapter-age-heading');
      if (ageHeading) ageHeading.hidden = !items.some(function (row) { return !row.hidden && row.dataset.restricted === 'true'; });
      var status = document.getElementById('toc-status');
      if (status) status.textContent = query ? '找到 ' + count + ' ' + (list.dataset.unit || '章') : '';
      if (empty) empty.hidden = count > 0;
    }
    if (input && toggle && panel) {
      input.oninput = update;
      toggle.onclick = function () {
        var open = this.getAttribute('aria-expanded') !== 'true';
        this.setAttribute('aria-expanded', String(open));
        this.textContent = open ? '收起搜尋' : '搜尋章節';
        panel.hidden = !open;
        if (open) input.focus();
        else { input.value = ''; update(); }
      };
      input.onkeydown = function (event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          toggle.click();
          toggle.focus();
        }
      };
    }
    update();
  }
  var AGE_KEY = 'paper_shelf_age_18_session_v1';
  var ageMemory = false;
  var ageStorage = true;
  var promptVisible = false;
  var routePages = null;
  var staticPage = null;
  function ageConfirmed() {
    if (!ageStorage) return ageMemory;
    try {
      var saved = sessionStorage.getItem(AGE_KEY) === 'confirmed';
      // Do not trust a stale marker when this browser now rejects session writes.
      if (saved) sessionStorage.setItem(AGE_KEY, 'confirmed');
      ageMemory = saved;
    }
    catch (_) { ageStorage = false; }
    return ageMemory;
  }
  function changeAge(confirmed) {
    ageMemory = confirmed;
    try {
      if (confirmed) sessionStorage.setItem(AGE_KEY, 'confirmed');
      else sessionStorage.removeItem(AGE_KEY);
      ageStorage = true;
    } catch (_) { ageStorage = false; }
  }
  function record() {
    if (!routePages) return staticPage;
    var found = routePages[window.NightPagesNavigation.intent().route];
    return found || {hasRestricted:false, default:{title:'找不到章節',mode:'home',header:'<a class="brand-link" href="#/">返回書架</a>',body:'<h1>找不到指定的作品或章節</h1><p><a href="#/">返回書架</a></p>'}};
  }
  function scrollSection() {
    var raw = location.hash || '';
    var section = routePages ? raw.slice(1).split('#')[1] : raw.slice(1);
    if (!/^section-[1-6]$/.test(section || '')) return false;
    var target = document.getElementById(section);
    if (target && target.scrollIntoView) { target.scrollIntoView(); return true; }
    return false;
  }
  // Hong Kong uses UTC+08:00 year-round. Compare calendar days, not elapsed hours.
  const DAY_MS = 86400000;
  const HK_OFFSET = 8 * 3600000;
  let newReleaseTimer;
  function refreshNewReleases() {
    if (newReleaseTimer !== undefined) clearTimeout(newReleaseTimer);
    const shelf = document.querySelector('.catalog-list[data-new-max]');
    if (!shelf || !Number(shelf.dataset.newMax)) return;
    const candidates = Array.from(shelf.querySelectorAll('[data-published]'));
    if (!candidates.length) return;
    const nowHK = Date.now() + HK_OFFSET;
    const today = Math.floor(nowHK / DAY_MS);
    const eligible = candidates.filter(function (badge) {
      const first = Date.parse(badge.dataset.published + 'T00:00:00Z') / DAY_MS;
      return today >= first && today - first < Number(shelf.dataset.newDays);
    });
    eligible.sort(function (a, b) {
      return b.dataset.published.localeCompare(a.dataset.published) ||
             a.dataset.slug.localeCompare(b.dataset.slug, 'en');
    });
    const selected = eligible.slice(0, Number(shelf.dataset.newMax));
    candidates.forEach(function (badge) { badge.hidden = !selected.includes(badge); });
    newReleaseTimer = setTimeout(refreshNewReleases, DAY_MS - nowHK % DAY_MS);
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshNewReleases();
  });
  addEventListener('pageshow', refreshNewReleases);

  function renderAgePage(options) {
    options = options || {};
    closePreferences(false);
    if(window.NightPagesProgress)window.NightPagesProgress.beforeRender();
    if(window.NightPagesSpeech)window.NightPagesSpeech.destroy();
    var page = record();
    if (!page) { prefs(); initToc(); progress(); return; }
    var confirmed = options.lock ? false : ageConfirmed();
    var frame = promptVisible && !options.lock ? page.prompt : (confirmed ? page.unlocked : page.default);
    frame = frame || page.default;
    document.title = frame.title;
    document.getElementById('header-left').innerHTML = frame.header;
    // Retain the static shelf on first load so eager images are not restarted.
    if (!(options.initial && frame === page.default && document.querySelector('.home-grid'))) {
      document.getElementById('main-inner').innerHTML = frame.body;
    }
    refreshNewReleases();
    ['header-inner','main-inner','footer-inner'].forEach(function (id) {
      document.getElementById(id).className = 'container' + (frame.mode === 'home' ? '' : ' container--' + frame.mode) + (id === 'header-inner' ? ' site-header__inner' : '');
    });
    var revoke = document.querySelector('.age-revoke');
    var homeRevoke = document.querySelector('.home-age-revoke');
    if (homeRevoke) homeRevoke.hidden = !page.hasRestricted || !confirmed;
    if (revoke) revoke.hidden = !page.hasRestricted || !confirmed || !!homeRevoke;
    prefs(); initToc(); progress();
    if(window.NightPagesProgress)window.NightPagesProgress.afterRender(options);
    if(window.NightPagesOffline)window.NightPagesOffline.refresh();
    if (options.focus) {
      var heading = document.querySelector('main h1');
      if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({preventScroll:true}); }
    }
  }
  function init() {
    var single = document.getElementById('preview-pages');
    var current = document.getElementById('paper-page');
    routePages = single ? JSON.parse(single.textContent) : null;
    staticPage = current ? JSON.parse(current.textContent) : null;
    document.documentElement.dataset.js = 'true';
    renderAgePage({initial:true});
    scrollSection();
  }
  window.initPaperPage = function () { prefs(); initToc(); progress(); };
  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-action]');
    if (!button) return;
    var action = button.dataset.action;
    if(action==='preferences-open'){if(preferencesOpen)closePreferences(true);else openPreferences();}
    if(action==='preferences-close')closePreferences(true);
    if(action==='preferences-reset'&&window.NightPagesPrefs)window.NightPagesPrefs.reset();
    if(action==='toggle-theme'&&window.NightPagesPrefs){var current=window.NightPagesPrefs.get();window.NightPagesPrefs.set({theme:current.effectiveTheme==='dark'?'light':'dark'});}

    if (action === 'copy-link') copyLink();
    if(action === 'speech-open'){var panel=document.querySelector('.speech-controls'),body=document.querySelector('.reader-body');if(panel && body && window.NightPagesSpeech){panel.hidden=false;button.setAttribute('aria-expanded','true');window.NightPagesSpeech.mount(body,panel,{onComplete:function(){if(window.NightPagesProgress)window.NightPagesProgress.completeAudio();}});}}
    if(action === 'speech-close'){if(window.NightPagesSpeech)window.NightPagesSpeech.destroy();var panel=document.querySelector('.speech-controls');if(panel)panel.hidden=true;var entry=document.querySelector('[data-action="speech-open"]');if(entry){entry.setAttribute('aria-expanded','false');entry.focus({preventScroll:true});}}
    if (action === 'show-age') { promptVisible = true; renderAgePage({focus:true}); window.scrollTo(0,0); }
    if (action === 'confirm-age') { changeAge(true); promptVisible = false; renderAgePage({focus:true}); window.scrollTo(0,0); }
    if (action === 'hide-age' || action === 'decline-age') {
      changeAge(false); promptVisible = false; renderAgePage({focus:true});
    }
  });
  var navigationFrame=0;
  function navigate(){if(navigationFrame)return;navigationFrame=requestAnimationFrame(function(){navigationFrame=0;promptVisible=false;renderAgePage({focus:true});scrollSection();});}
  addEventListener('hashchange',navigate);addEventListener('popstate',navigate);
  addEventListener('pagehide',function(){if(window.NightPagesProgress)window.NightPagesProgress.save();if(window.NightPagesSpeech)window.NightPagesSpeech.destroy();if(record()&&record().hasRestricted){promptVisible=false;renderAgePage({lock:true});}});
  addEventListener('pageshow',function(event){if(event&&event.persisted){if(record()&&record().hasRestricted)renderAgePage();else{prefs();if(window.NightPagesProgress)window.NightPagesProgress.afterRender({keepBrowserPosition:true});}scrollSection();}else prefs();});
  addEventListener('scroll', progress, {passive:true});
  addEventListener('resize', function () { progress(); measureBookSynopsis(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
