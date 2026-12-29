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
  var preferencesOpen=false,preferencesReturn=null,preferencesBefore=null,preferencesEntry=null,preferencesBackground=[];
  function prefs() {
    var api=window.NightPagesPrefs;if(!api)return;var values=api.get();
    document.querySelectorAll('[data-action="toggle-theme"]').forEach(function(button){button.textContent=values.effectiveTheme==='dark'?'日間':'夜間';button.setAttribute('aria-pressed',String(values.effectiveTheme==='dark'));});
    document.querySelectorAll('[data-pref]').forEach(function(field){field.value=String(values[field.dataset.pref]);});
    var status=document.querySelector('.preferences-status');if(status)status.textContent=values.persistent?'關閉設定後返回原閱讀位置。':'本機儲存不可用；設定暫時在本頁有效。';
  }
  function openPreferences(entry) {
    var panel=document.getElementById('reading-preferences'), progress=window.NightPagesProgress;
    if(!panel || preferencesOpen) return;
    if(progress) {
      progress.save();
      preferencesReturn=progress.captureLayout?.() || progress.captureLive();
      progress.suspendLayout(preferencesReturn);
    } else preferencesReturn={plain:true,y:scrollY};
    preferencesOpen=true;
    preferencesEntry=entry;
    entry.setAttribute('aria-expanded','true');
    panel.hidden=false;
    document.documentElement.classList.add('preferences-open');
    prefs();
    if(panel.showModal) panel.showModal();
    else {
      panel.setAttribute('open','');
      preferencesBackground=Array.from(document.body.children).filter(function(node){return node!==panel && !node.inert;});
      preferencesBackground.forEach(function(node){node.inert=true;});
    }
    panel.querySelector('.preferences-content').scrollTop=0;
    var size=panel.querySelector('[data-pref="size"]');
    size.focus({preventScroll:true});
    var content=panel.querySelector('.preferences-content');
    if(size.getBoundingClientRect().bottom>content.getBoundingClientRect().bottom) {
      size.scrollIntoView({block:'nearest',behavior:'instant'});
    }
  }
  function closePreferences(restore) {
    if(!preferencesOpen) return;
    var panel=document.getElementById('reading-preferences');
    preferencesOpen=false;
    if(panel.close) panel.close();
    else panel.removeAttribute('open');
    panel.hidden=true;
    preferencesBackground.forEach(function(node){node.inert=false;});
    preferencesBackground=[];
    document.documentElement.classList.remove('preferences-open');
    if(preferencesEntry) {
      preferencesEntry.setAttribute('aria-expanded','false');
      if(restore && preferencesEntry.isConnected) preferencesEntry.focus({preventScroll:true});
    }
    if(window.NightPagesProgress) window.NightPagesProgress.resumeLayout(restore ? preferencesReturn : null);
    else if(restore && preferencesReturn) window.scrollTo({top:preferencesReturn.y||0,behavior:'instant'});
    preferencesEntry=preferencesReturn=null;
  }
  if(window.NightPagesPrefs)window.NightPagesPrefs.subscribe(function(event){var progress=window.NightPagesProgress;if(event.phase==='before'&&!preferencesOpen&&progress){preferencesBefore=progress.captureLayout?.() || progress.captureLive();progress.suspendLayout(preferencesBefore);}if(event.phase==='after'){prefs();measureBookSynopsis();if(!preferencesOpen&&progress){progress.resumeLayout(preferencesBefore);preferencesBefore=null;}}});
  document.addEventListener('change',function(event){var field=event.target;if(field.dataset&&field.dataset.pref&&window.NightPagesPrefs){var change={};change[field.dataset.pref]=/^(size|leading)$/.test(field.dataset.pref)?Number(field.value):field.value;window.NightPagesPrefs.set(change);}});
  document.addEventListener('cancel',function(event) {
    if(!preferencesOpen || event.target.id!=='reading-preferences') return;
    event.preventDefault();
    closePreferences(true);
  },true);
  document.addEventListener('keydown',function(event) {
    if(!preferencesOpen) return;
    var panel=document.getElementById('reading-preferences');
    if(event.key==='Escape' && !panel.showModal) { event.preventDefault(); closePreferences(true); }
    if(event.key!=='Tab') return;
    var controls=panel.querySelectorAll('select:not(:disabled),button:not(:disabled)');
    var first=controls[0], last=controls[controls.length-1];
    if(!panel.contains(document.activeElement) || document.activeElement===(event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  function toast(message) {
    var el = document.getElementById('app-toast');
    el.textContent = message;
    el.classList.add('toast--visible');
    clearTimeout(el.timer);
    el.timer = setTimeout(function () { el.classList.remove('toast--visible'); }, 2500);
  }
  function fallbackCopy(button, value, scope) {
    var row = button.closest('.share-row');
    var field = row.querySelector('.copy-fallback');
    if (!field) {
      field = document.createElement('textarea');
      field.setAttribute('aria-label', scope + '連結，請手動複製');
      field.className = 'copy-fallback';
      row.appendChild(field);
    }
    field.value = value;
    field.focus();
    field.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (_) {}
    if (copied) { field.remove(); toast('已複製' + scope + '固定連結'); }
    else { toast('請在連結欄長按或按 Ctrl/Cmd+C 複製'); }
  }
  function copyLink(button) {
    var scope = button.dataset.copyScope === 'book' ? '本書' : '本章';
    var value = window.NightPagesNavigation?window.NightPagesNavigation.canonicalURL():location.href;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () { toast('已複製' + scope + '固定連結'); }, function () { fallbackCopy(button, value, scope); });
    } else { fallbackCopy(button, value, scope); }
  }
  function progress() {
    var bar = document.getElementById('reading-progress');
    if (!bar) return;
    if (window.NightPagesFolio) { window.NightPagesFolio.update(); return; }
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
  function showChapterSummary(button, expanded) {
    button.setAttribute('aria-expanded', String(expanded));
    document.getElementById(button.getAttribute('aria-controls')).hidden = !expanded;
    progress();
  }
  function resetSummaryControls() {
    var button = document.querySelector('[data-action="chapter-summary"]');
    if (button) showChapterSummary(button, false);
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
    var volumes = document.querySelector('.toc-volume-links');
    var empty = document.getElementById('toc-empty');
    function update() {
      var query = input ? input.value.trim().normalize('NFKC').toLowerCase() : '';
      var numeric = /^(?:第\s*)?(\d+)(?:\s*[章節回])?$/.exec(query);
      var count = 0;
      items.forEach(function (row) {
        var matches = !query || (numeric ? row.dataset.order !== '' && Number(row.dataset.order) === Number(numeric[1]) :
          [row.dataset.title, row.dataset.displayTitle].some(function (title) {
            return title && title.normalize('NFKC').toLowerCase().includes(query);
          }));
        row.hidden = !matches;
        if (matches) count++;
      });
      headings.forEach(function (heading) {
        heading.hidden = !items.some(function (row) { return !row.hidden && (heading.dataset.group ? row.dataset.group === heading.dataset.group : row.dataset.volume === heading.dataset.volume); });
      });
      var ageHeading = list.querySelector('.chapter-age-heading');
      if (ageHeading) ageHeading.hidden = !items.some(function (row) { return !row.hidden && row.dataset.restricted === 'true'; });
      if (volumes) volumes.hidden = !!query;
      var status = document.getElementById('toc-status');
      if (status) status.textContent = query ? '找到 ' + count + ' ' + (list.dataset.unit || '章') : '';
      if (empty) empty.hidden = count > 0;
    }
    if (input && toggle && panel) {
      input.oninput = update;
      toggle.onclick = function () {
        var open = this.getAttribute('aria-expanded') !== 'true';
        this.setAttribute('aria-expanded', String(open));
        var label = this.querySelector('span') || this;
        label.textContent = open ? '收起搜尋' : '搜尋章節';
        panel.hidden = !open;
        if (open) input.focus();
        else { input.value = ''; update(); }
      };
      input.onkeydown = function (event) {
        if (event.isComposing) return;
        if (event.key === 'Enter' && this.value.trim()) {
          var results = list.querySelectorAll('.chapter-item:not([hidden]) .chapter-link');
          if (results.length === 1) results[0].click();
          else if (results.length) results[0].focus();
          event.preventDefault();
        } else if (event.key === 'Escape') {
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
  // Keep the pages visited by continuous reading available for Back and Forward.
  var staticPages = new Map();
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
    if (!routePages) return staticPages.get(location.pathname);
    var found = routePages[window.NightPagesNavigation.intent().route];
    return found || {hasRestricted:false, default:{title:'找不到章節',mode:'home',header:'<a class="brand-link" href="#/">返回書架</a>',body:'<h1>找不到指定的作品或章節</h1><p><a href="#/">返回書架</a></p>'}};
  }
  function routeFragment() {
    var raw = location.hash || '';
    return routePages ? raw.slice(1).split('#')[1] || '' : raw.slice(1);
  }
  function scrollSection() {
    var section = routeFragment();
    if (!/^section-[1-6]$/.test(section || '')) return false;
    var target = document.getElementById(section);
    if (target && target.scrollIntoView) {
      target.setAttribute('tabindex','-1');
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'start',behavior:'instant'});
      if(window.NightPagesProgress && window.NightPagesProgress.syncPosition) window.NightPagesProgress.syncPosition();
      return true;
    }
    return false;
  }

  function chapterTarget() {
    var fragment = routeFragment();
    if (!/^toc-chapter-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fragment)) return null;
    var row = document.getElementById(fragment);
    return row?.matches('.book-toc .chapter-item') ? row : null;
  }

  function showChapterTarget(target, shouldFocus, keepsScroll) {
    if (!target) return false;
    var link = target.querySelector('.chapter-link');
    if (!link) return false;
    target.classList.add('chapter-item--current');
    link.setAttribute('aria-current','location');
    if (!shouldFocus || keepsScroll) return true;
    function place() {
      link.focus({preventScroll:true});
      target.scrollIntoView({block:'center',behavior:'instant'});
    }
    place();
    function settleFocus() {
      requestAnimationFrame(function () {
        if (chapterTarget()!==target) return;
        var focused=document.activeElement;
        if (focused===document.body || focused===target) place();
      });
    }
    if (document.readyState==='complete') settleFocus();
    else addEventListener('load',settleFocus,{once:true});
    return true;
  }

  var standalonePositions = new Map(), standaloneView = null, standaloneSequence = 0, standaloneRestore = null;
  function cancelStandaloneRestore() {
    standaloneRestore = null;
    document.documentElement.classList.remove('preview-positioning');
  }
  function positionStandalone(frame, options, target) {
    if(!routePages || options.lock) return;
    if('scrollRestoration' in history)history.scrollRestoration='manual';
    var state = history.state || {};
    var view = state.nightPagesView;
    if(!view || view.href !== location.href) {
      view = {href: location.href, id: Date.now() + '-' + (++standaloneSequence)};
      history.replaceState(Object.assign({}, state, {nightPagesView:view}), '');
    }
    standaloneView = frame.mode === 'reading' ? null : view;
    if(standaloneView && (options.initial || options.navigate)) {
      var hasPosition = standalonePositions.has(view.id);
      var y = standalonePositions.get(view.id) || 0;
      if(/#(?:shelf-heading|latest-updates)$/.test(location.hash) || (target && !hasPosition)) {cancelStandaloneRestore();return false;}
      var restore = {view:view,y:y,height:0,stable:0};
      standaloneRestore = restore;
      window.scrollTo({top:y, behavior:'instant'});
      requestAnimationFrame(function stabilize(){
        if(standaloneRestore!==restore)return;
        if(standaloneView!==view || view.href!==location.href){cancelStandaloneRestore();return;}
        var height=document.documentElement.scrollHeight;
        var expected=Math.min(restore.y,Math.max(0,height-innerHeight));
        var reached=Math.abs(scrollY-expected)<1;
        if(!reached)window.scrollTo({top:expected,behavior:'instant'});
        restore.stable=height===restore.height&&reached?restore.stable+1:0;
        restore.height=height;
        if(restore.stable>=2)cancelStandaloneRestore();
        else requestAnimationFrame(stabilize);
      });
      return hasPosition;
    }
  }
  function rememberStandalone() {
    if(!standaloneRestore && standaloneView && standaloneView.href === location.href) {
      standalonePositions.set(standaloneView.id, scrollY);
    }
  }
  function interruptStandaloneRestore(event) {
    if(!standaloneRestore || !event.isTrusted)return;
    if(event.type==='keydown'&&!/^(?:PageDown|PageUp|ArrowDown|ArrowUp|End|Home| )$/.test(event.key))return;
    if(event.type==='keydown' && event.target.closest('button,input,select,textarea,dialog,[contenteditable]'))return;
    cancelStandaloneRestore();
    rememberStandalone();
  }
  ['pointerdown','wheel','touchmove','keydown'].forEach(function(type){
    addEventListener(type,interruptStandaloneRestore,{passive:true,capture:true});
  });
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

  var renderedRoute = null;
  function renderAgePage(options) {
    options = options || {};
    closePreferences(false);
    if(window.NightPagesProgress)window.NightPagesProgress.beforeRender();
    if(window.NightPagesSpeech)window.NightPagesSpeech.destroy();
    var page = record();
    if (!page) { prefs(); initToc(); progress(); return; }
    renderedRoute = location.href;
    var confirmed = options.lock ? false : ageConfirmed();
    var frame = promptVisible && !options.lock ? page.prompt : (confirmed ? page.unlocked : page.default);
    frame = frame || page.default;
    cancelStandaloneRestore();
    if(routePages && !options.lock && frame.mode!=='reading' && (options.initial || options.navigate)) {
      document.documentElement.classList.add('preview-positioning');
    }
    document.title = frame.title;
    // A chapter can already be visible and scrolled while this script downloads.
    var initialReading = options.initial && !routePages && frame.mode === 'reading' &&
      frame.header === page.default.header && frame.body === page.default.body;
    if (!initialReading) document.getElementById('header-left').innerHTML = frame.header;
    // Retain the static shelf on first load so eager images are not restarted.
    var initialShelf = options.initial && frame === page.default && (!routePages || page === routePages['/']);
    if (!initialReading && (!initialShelf || !document.querySelector('.home-grid'))) {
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
    var restored = window.NightPagesProgress && window.NightPagesProgress.afterRender(options);
    if(window.NightPagesOffline)window.NightPagesOffline.refresh();
    if(!window.NightPagesProgress)window.NightPagesFolio?.refresh();
    var target = chapterTarget();
    var keptScroll = positionStandalone(frame, options, target);
    var chapterLocated = showChapterTarget(target, options.initial || options.navigate || options.focus, keptScroll);
    if (options.focus && !restored && !chapterLocated && !scrollSection()) {
      var heading = document.querySelector('main h1');
      if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({preventScroll:true}); }
    }
    return chapterLocated;
  }
  function exposePreviewMasthead() {
    if (!routePages || !window.NightPagesNavigation) return;
    window.NightPagesNavigation.previewMasthead = function () {
      var template = document.createElement('template');
      template.innerHTML = routePages['/']?.default?.header || '';
      return template.content.querySelector('.site-logo')?.getAttribute('src');
    };
  }
  function protectStickyFocus() {
    var header = document.querySelector('.site-header');
    if (!header) return;
    var tabUntil = 0, settlingFocus = null;
    function setInset() {
      var height = header.getBoundingClientRect().height;
      document.documentElement.style.setProperty('--site-focus-inset', Math.ceil(height + 6) + 'px');
      document.documentElement.style.setProperty('--reader-header-size', height + 'px');
    }
    setInset();
    if (window.ResizeObserver) new ResizeObserver(setInset).observe(header);
    else addEventListener('resize', setInset);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Tab') tabUntil = Date.now() + 200;
      if (/^(?:Tab|PageDown|PageUp|End|Home|ArrowUp|ArrowDown| )$/.test(event.key)) settlingFocus = null;
    }, true);
    ['wheel','touchmove','pointerdown'].forEach(function (type) {
      addEventListener(type, function () { settlingFocus = null; }, {passive:true,capture:true});
    });
    function reveal() {
      if (!settlingFocus) return;
      var control = settlingFocus.control;
      if (control !== document.activeElement || Date.now() > settlingFocus.until) {
        settlingFocus = null;
        return;
      }
      var top = header.getBoundingClientRect().bottom + 6;
      var bounds = control.getBoundingClientRect();
      if (bounds.top >= top || !bounds.height) return;
      var y = Math.max(0, scrollY + bounds.top - top);
      if (Math.abs(scrollY-y)<1) return;
      if (window.NightPagesProgress?.scrollForFocus) window.NightPagesProgress.scrollForFocus(y);
      else window.scrollTo({top:y,behavior:'instant'});
    }
    document.addEventListener('focusin', function (event) {
      var control = event.target;
      if (!(control instanceof HTMLElement) || control.tabIndex < 0 ||
          (Date.now() > tabUntil && !control.matches(':focus-visible')) ||
          control.closest('.site-header, .skip-link, dialog, .speech-toolbar')) return;
      // A native smooth End or PageDown can still be settling after the next Tab receives focus.
      settlingFocus = {control:control,until:Date.now()+500};
      reveal();
      requestAnimationFrame(reveal);
    });
    addEventListener('scroll', reveal, {passive:true});
  }
  function init() {
    var single = document.getElementById('preview-pages');
    var current = document.getElementById('paper-page');
    routePages = single ? JSON.parse(single.textContent) : null;
    exposePreviewMasthead();
    if(routePages && 'scrollRestoration' in history)history.scrollRestoration='manual';
    if (current) staticPages.set(location.pathname, JSON.parse(current.textContent));
    var nav = !single && window.NightPagesNavigation?.intent();
    var keepBrowserPosition = !!(scrollY && nav && !nav.start && !nav.resume && !nav.section);
    document.documentElement.dataset.js = 'true';
    renderAgePage({initial:true, keepBrowserPosition:keepBrowserPosition});
    protectStickyFocus();
    scrollSection();
  }
  window.initPaperPage = function () { prefs(); initToc(); progress(); };

  function openSpeech(continuation) {
    var panel = document.querySelector('.speech-controls');
    var body = document.querySelector('.reader-body');
    if (!panel || !body || !window.NightPagesSpeech) return;
    panel.hidden = false;
    document.querySelector('[data-action="speech-open"]').setAttribute('aria-expanded', 'true');
    window.NightPagesSpeech.mount(body, panel, {
      continuation: continuation,
      onComplete: function () { if (window.NightPagesProgress) window.NightPagesProgress.completeAudio(); },
      onEnd: offerNextChapter
    });
  }

  async function loadChapter(url) {
    if (routePages) return routePages[url.hash.slice(1)];
    if (staticPages.has(url.pathname)) return staticPages.get(url.pathname);
    var response = await fetch(url.href, {mode: 'same-origin', redirect: 'error'});
    if (!response.ok) throw Error('Chapter unavailable');
    var page = new DOMParser().parseFromString(await response.text(), 'text/html');
    return JSON.parse(page.getElementById('paper-page').textContent);
  }

  function offerNextChapter(continuation) {
    var link = document.querySelector('.next-chapter-callout a[href]');
    if (!link) return;
    var source = location.href, url = new URL(link.href);
    var dialog = document.createElement('dialog');
    dialog.className = 'speech-next';
    dialog.setAttribute('aria-labelledby', 'speech-next-heading');
    dialog.setAttribute('aria-describedby', 'speech-next-name');
    dialog.innerHTML = '<h2 id="speech-next-heading">要繼續朗讀下一章嗎？</h2>' +
      '<p id="speech-next-name"></p><p role="status"></p>' +
      '<form method="dialog"><button class="btn btn--quiet" autofocus>否，留在本章</button>' +
      '<button class="btn btn--primary" type="button">是，繼續朗讀</button></form>';
    dialog.querySelector('#speech-next-name').textContent = link.textContent;
    var yes = dialog.querySelector('.btn--primary');
    var status = dialog.querySelector('[role="status"]');
    var modal = typeof dialog.showModal === 'function';

    async function proceed() {
      yes.disabled = true;
      status.textContent = '正在載入下一章…';
      try {
        var page = await loadChapter(url);
        if (!page || !page.unlocked || page.unlocked.mode !== 'reading') throw Error('Missing chapter');
        if (!link.isConnected || source !== location.href || (modal && !dialog.open)) return;
        // Stay in the document where the reader started speech. Only this
        // explicit choice can start playback, never a URL, reload or history entry.
        if (window.NightPagesProgress) window.NightPagesProgress.prepareNavigation();
        history.pushState(null, '', url.href);
        if (!routePages) staticPages.set(url.pathname, page);
      } catch (_) {
        yes.disabled = false;
        status.textContent = '未能載入下一章，請稍後再試。';
        if (!modal) toast(status.textContent);
        return;
      }
      if (modal) dialog.close();
      renderAgePage({focus:true, navigate:true});
      if (window.NightPagesCountChapter) window.NightPagesCountChapter(page);
      openSpeech(continuation);
    }

    if (!modal) {
      if (window.confirm('要繼續朗讀下一章嗎？\n' + link.textContent)) proceed();
      return;
    }
    yes.onclick = proceed;
    dialog.onclose = function () { dialog.remove(); };
    document.querySelector('.speech-controls').appendChild(dialog);
    dialog.showModal();
  }

  document.addEventListener('click', function (event) {
    if(standaloneView && event.target.closest('a'))rememberStandalone();
    var contents=event.target.closest('a[data-chapter-contents]');
    if(routePages && contents && !event.defaultPrevented && !event.button && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      history.pushState(null,'',contents.href);
      promptVisible=false;
      renderAgePage({focus:true,navigate:true});
      return;
    }
    var section=event.target.closest('a[data-section-jump]');
    if(section && section.href===location.href && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && scrollSection()) {
      event.preventDefault();
      return;
    }
    var button = event.target.closest('[data-action]');
    if (!button) return;
    var action = button.dataset.action;
    if(action==='preferences-open'){if(preferencesOpen)closePreferences(true);else openPreferences(button);}
    if(action==='preferences-close')closePreferences(true);
    if(action==='preferences-reset'&&window.NightPagesPrefs)window.NightPagesPrefs.reset();
    if(action==='toggle-theme'&&window.NightPagesPrefs){var current=window.NightPagesPrefs.get();window.NightPagesPrefs.set({theme:current.effectiveTheme==='dark'?'light':'dark'});}

    if (action === 'copy-link') copyLink(button);
    if (action === 'chapter-summary') showChapterSummary(button, button.getAttribute('aria-expanded') !== 'true');
    if (action === 'speech-open') openSpeech();
    if(action === 'speech-close'){if(window.NightPagesSpeech)window.NightPagesSpeech.destroy();var panel=document.querySelector('.speech-controls');if(panel)panel.hidden=true;var entry=document.querySelector('[data-action="speech-open"]');if(entry){entry.setAttribute('aria-expanded','false');entry.focus({preventScroll:true});}}
    if (action === 'show-age') { promptVisible = true; renderAgePage({focus:true}); window.scrollTo(0,0); }
    if (action === 'confirm-age') { changeAge(true); promptVisible = false; if(!renderAgePage({focus:true}))window.scrollTo(0,0); }
    if (action === 'hide-age' || action === 'decline-age') {
      changeAge(false); promptVisible = false; renderAgePage({focus:true});
    }
  });
  var navigationFrame=0;
  function navigate(event) {
    // A standalone history traversal can dispatch hashchange after popstate has rendered it.
    if (routePages && event.type === 'hashchange' && (event.newURL === renderedRoute || event.newURL !== location.href)) return;
    if (navigationFrame) return;
    navigationFrame = requestAnimationFrame(function () {
      navigationFrame = 0;
      // A reload clears the in-memory chapters, but not their history entries.
      if (!routePages && !staticPages.has(location.pathname)) { location.reload(); return; }
      promptVisible = false;
      renderAgePage({focus:true, navigate:true});
    });
  }
  addEventListener('hashchange',navigate);addEventListener('popstate',navigate);
  var retainedReader=null;
  addEventListener('pagehide',function(event){
    var progress=window.NightPagesProgress;
    if(event.persisted && document.querySelector('.reader-article'))retainedReader=progress?.captureLayout?.();
    progress?.save();
    window.NightPagesSpeech?.destroy();
    if(record()?.hasRestricted){promptVisible=false;renderAgePage({lock:true});}
  });
  addEventListener('pageshow',function(event){
    resetSummaryControls();
    if(event.persisted){
      if(record()?.hasRestricted)renderAgePage({restoreReader:retainedReader});
      else{prefs();window.NightPagesProgress?.afterRender({keepBrowserPosition:true});}
      retainedReader=null;
      scrollSection();
    }else prefs();
  });
  addEventListener('scroll', function(){rememberStandalone();progress();}, {passive:true});
  addEventListener('resize', function () { progress(); measureBookSynopsis(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
