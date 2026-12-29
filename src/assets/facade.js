/* Shelf filters and in-page links in the published and standalone editions. */
(function () {
  'use strict';

  var selectedFilter = 'all';
  var shelfQuery = '';
  var visibleBooks = new Set();
  var currentShelf;
  var restoring = false;
  var restoreId = 0;
  var saveTimer;
  var returnKey = 'night-pages:shelf-return-v1';
  var backupPrefix = 'night-pages:shelf-history-v1:';

  function normalized(value) { return value.normalize('NFKC').toLowerCase().trim(); }

  function shelfAddress() { return location.pathname + location.search + location.hash; }

  function saveEntry(entry, backupOnly) {
    var old = history.state && typeof history.state === 'object' ? history.state : {};
    if (!backupOnly) {
      try { history.replaceState(Object.assign({}, old, {nightPagesShelf: entry}), ''); } catch (_) {}
    }
    try { sessionStorage.setItem(backupPrefix + entry.address, JSON.stringify(entry)); } catch (_) {}
  }

  function historyBackup() {
    var navigation = performance.getEntriesByType('navigation')[0]?.type;
    // A new navigation does not inherit the choices of another history entry or tab.
    if (navigation !== 'back_forward' && navigation !== 'reload') return null;
    try {
      if (navigation === 'back_forward') {
        var target = JSON.parse(sessionStorage.getItem(returnKey));
        if (target?.address === shelfAddress()) {
          sessionStorage.removeItem(returnKey);
          return target;
        }
      }
      var entry = JSON.parse(sessionStorage.getItem(backupPrefix + shelfAddress()));
      return entry?.address === shelfAddress() ? entry : null;
    } catch (_) { return null; }
  }

  function saveShelf(backupOnly) {
    clearTimeout(saveTimer);
    var shelf = document.querySelector('.home-catalog');
    if (!shelf || shelf !== currentShelf || restoring) return;
    var entry = {address: shelfAddress(), type: selectedFilter, query: shelfQuery,
      author: shelf.querySelector('[data-picker-by]')?.value || '', budget: shelf.querySelector('[data-picker-limit]')?.value || '',
      open: Boolean(shelf.querySelector('.reading-picker')?.open), scroll: scrollY, savedAt: Date.now()};
    saveEntry(entry, backupOnly);
  }

  function scheduleShelfSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveShelf, 450);
  }

  function restoreShelf(shelf) {
    currentShelf = shelf;
    var saved = history.state?.nightPagesShelf;
    var reloading = performance.getEntriesByType('navigation')[0]?.type === 'reload';
    var backup = reloading || saved?.address !== shelfAddress() ? historyBackup() : null;
    var entry = saved?.address === shelfAddress() && !(reloading && backup && backup.savedAt >= (saved.savedAt || 0)) ? saved : backup || {};
    if (entry.address && entry !== saved) saveEntry(entry);
    selectedFilter = Array.from(shelf.querySelectorAll('[data-shelf-filter]')).some(function (button) { return button.dataset.shelfFilter === entry.type; }) ? entry.type : 'all';
    shelfQuery = typeof entry.query === 'string' ? entry.query : '';
    var picker = shelf.querySelector('.reading-picker');
    if (picker) {
      picker.open = Boolean(entry.open);
      for (var [key, selector] of [['author', '[data-picker-by]'], ['budget', '[data-picker-limit]']]) {
        var select = picker.querySelector(selector);
        select.value = Array.from(select.options).some(function (option) { return option.value === entry[key]; }) ? entry[key] : '';
      }
    }
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    var id = ++restoreId;
    restoring = Number.isFinite(entry.scroll) && entry.scroll >= 0;
    if (!restoring) return;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (id !== restoreId || !shelf.isConnected) return;
        var shortfall = entry.scroll - (document.documentElement.scrollHeight - innerHeight);
        if (shortfall > 0 && window.matchMedia('(max-width: 670px)').matches) {
          shelf.style.setProperty('--mobile-shelf-min-height', Math.ceil(shelf.getBoundingClientRect().height + shortfall) + 'px');
        }
        window.scrollTo({top: entry.scroll, behavior: 'instant'});
        restoring = false;
      });
    });
  }

  function duration(total) {
    var hours = Math.floor(total / 60);
    var minutes = total % 60;
    return (hours ? hours + ' 小時' : '') + (hours && minutes ? ' ' : '') + (minutes ? minutes + ' 分鐘' : '');
  }

  function pickerReading(entry, pace) {
    var total = Number(entry.dataset.pickerTotal);
    var opening = Number(entry.dataset.pickerOpening);
    var read = entry.querySelector('.picker-read');
    var sample = entry.querySelector('.picker-opening');
    var time = entry.querySelector('.picker-time');
    if (!read.dataset.start) read.dataset.start = read.getAttribute('href');
    var next = window.NightPagesLibrary?.readingNext?.(entry.dataset.pickerBook);
    var progress = next && (next.lastChapterNumber || next.resume || next.completed);
    read.removeAttribute('aria-label');
    sample.removeAttribute('aria-label');
    if (!progress) {
      time.textContent = time.dataset.pickerUnit + ' · 約 ' + duration(total);
      read.href = sample.href = read.dataset.start;
      read.textContent = '開始閱讀';
      sample.textContent = '讀開篇 · 約 ' + duration(opening);
      return {whole: total, chapter: opening};
    }
    var chapters = entry.dataset.pickerChars.split(',').map(Number);
    var chapterIndex = next.chapterNumber - 1;
    var current = (chapters[chapterIndex] || 0) * (1 - Math.max(0, Math.min(1, next.fraction || 0)));
    var completed = new Set(next.readChapterNumbers || []);
    var remaining = chapters.reduce(function (chars, count, index) {
      if (index === chapterIndex) return chars + current;
      if (next.readChapterNumbers ? completed.has(index + 1) : index < chapterIndex) return chars;
      return chars + count;
    }, 0);
    var targetMinutes = Math.max(1, Math.ceil(current / pace));
    var remainingMinutes = Math.max(1, Math.ceil(remaining / pace));
    time.textContent = next.completed ? '已讀完' : '剩餘約 ' + duration(remainingMinutes);
    read.href = sample.href = next.href;
    read.textContent = next.completed ? '回到上次位置' : '繼續閱讀';
    sample.textContent = '接續一章 · 約 ' + duration(targetMinutes);
    var title = '《' + entry.querySelector('.picker-book-title').textContent + '》';
    read.setAttribute('aria-label', read.textContent + title + '，' + next.title);
    sample.setAttribute('aria-label', sample.textContent + '，' + title + '，' + next.title);
    return {whole: next.completed ? 0 : remainingMinutes, chapter: next.completed ? 0 : targetMinutes};
  }

  function updatePicker(picker) {
    if (!picker) return null;
    var controls = picker.querySelector('.picker-controls');
    controls.hidden = false;
    if (!picker.open) return null;
    var author = picker.querySelector('[data-picker-by]').value;
    var budget = Number(picker.querySelector('[data-picker-limit]').value);
    var limit = budget || Infinity;
    var whole = picker.querySelector('.picker-whole');
    var sample = picker.querySelector('.picker-sample');
    var matches = {whole: 0, sample: 0};
    var shortestChapter = Infinity;
    var shortestWhole = Infinity;
    var shortlisted = new Map();
    picker.querySelectorAll('[data-picker-author]').forEach(function (entry) {
      var estimate = pickerReading(entry, Number(picker.dataset.pickerPace));
      var eligible = visibleBooks.has(entry.dataset.pickerBook) && (author === '' || entry.dataset.pickerAuthor === author);
      if (budget && eligible && estimate.whole) {
        shortestChapter = Math.min(shortestChapter, estimate.chapter);
        shortestWhole = Math.min(shortestWhole, estimate.whole);
      }
      entry.hidden = !eligible || estimate.chapter > limit || (budget && !estimate.whole);
      var fits = estimate.whole <= limit;
      entry.querySelector('.picker-opening').hidden = fits;
      entry.querySelector('.picker-read').hidden = !fits;
      var list = (fits ? whole : sample).querySelector('.picker-list');
      if (entry.parentElement !== list) list.append(entry);
      if (!entry.hidden) {
        matches[fits ? 'whole' : 'sample']++;
        var detail = fits ? entry.querySelector('.picker-time') : entry.querySelector('.picker-opening');
        shortlisted.set(entry.dataset.pickerBook, detail.textContent);
      }
    });
    whole.hidden = !matches.whole;
    whole.querySelector('.picker-group').hidden = !budget;
    sample.hidden = !matches.sample;
    var count = matches.whole + matches.sample;
    picker.querySelector('.picker-empty').hidden = true;
    var type = document.querySelector('[data-shelf-filter="' + selectedFilter + '"]')?.textContent || '全部';
    var criteria = [type, shelfQuery && '搜尋「' + shelfQuery + '」', author, budget && budget + ' 分鐘內'].filter(Boolean);
    var status = criteria.join(' · ') + '｜' + (count ? count + ' 部作品' : '沒有符合條件的作品');
    if (!count && Number.isFinite(shortestChapter)) {
      status += '。' + (shortestChapter === shortestWhole
        ? '讀完一部作品最快約 ' + duration(shortestWhole)
        : '讀完開篇或接續的一章最快約 ' + duration(shortestChapter) + '，讀完一部作品最快約 ' + duration(shortestWhole));
    }
    var context = picker.querySelector('[data-picker-context]');
    if (context.textContent !== status) context.textContent = status;
    picker.querySelector('[data-picker-reset]').hidden = selectedFilter === 'all' && !shelfQuery.trim() && !author && !budget;
    picker.querySelector('[data-picker-relax-time]').hidden = Boolean(count || !budget);
    return {shortlisted: shortlisted, narrowed: Boolean(author || budget)};
  }

  function updateShelf() {
    var shelf = document.querySelector('.home-catalog');
    if (!shelf) {
      currentShelf = null;
      selectedFilter = 'all';
      shelfQuery = '';
      return;
    }
    if (shelf !== currentShelf) restoreShelf(shelf);
    var filters = shelf.querySelector('.shelf-filters');
    var search = shelf.querySelector('[data-shelf-search]');
    if (search.value !== shelfQuery) search.value = shelfQuery;
    var cards = Array.from(shelf.querySelectorAll('.catalog-list > .catalog-item'));
    search.closest('label').hidden = !cards.length;
    visibleBooks.clear();
    var terms = normalized(shelfQuery).split(/\s+/).filter(Boolean);
    cards.forEach(function (card) {
      var tags = (card.dataset.shelfTags || '').split(' ');
      var fields = normalized(Array.from(card.querySelectorAll('.book-title, .book-byline')).map(function (field) { return field.textContent; }).join(' '));
      card.hidden = (selectedFilter !== 'all' && !tags.includes(selectedFilter)) || !terms.every(function (term) { return fields.includes(term); });
      if (!card.hidden && card.dataset.book) visibleBooks.add(card.dataset.book);
    });
    var picker = updatePicker(shelf.querySelector('.reading-picker'));
    var count = 0;
    cards.forEach(function (card) {
      var detail = picker?.shortlisted.get(card.dataset.book);
      if (picker?.narrowed && !detail) card.hidden = true;
      if (!card.hidden) count++;
      var timing = card.querySelector('.catalog-estimate');
      if (timing) {
        timing.hidden = !detail || card.hidden;
        timing.textContent = detail || '';
      }
    });
    var resume = document.querySelector('#last-read-hero a');
    var slug = resume?.getAttribute('href')?.match(/(?:^|[/#])books\/([^/]+)\//)?.[1];
    var strip = shelf.querySelector('.shelf-colophon__resume');
    if (strip) {
      strip.hidden = !slug || !cards.some(function (card) { return !card.hidden && card.dataset.book === slug; });
      if (!strip.hidden) {
        var title = resume.querySelector('.resume-work')?.textContent;
        var chapter = resume.querySelector('.home-last-chapter')?.textContent;
        strip.href = resume.href;
        strip.textContent = '續讀《' + title + '》' + (chapter ? ' · ' + chapter : '');
      }
    }
    filters.hidden = !cards.length;
    filters.querySelectorAll('[data-shelf-filter]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.shelfFilter === selectedFilter));
    });
    var total = shelf.querySelector('[data-shelf-count]');
    total.hidden = !count;
    total.textContent = count + ' 部作品';
    var empty = shelf.querySelector('[data-shelf-empty]');
    empty.hidden = count > 0 || Boolean(picker);
    var filtered = selectedFilter !== 'all' || Boolean(shelfQuery.trim());
    empty.querySelector('[data-shelf-empty-message]').textContent = filtered ? '沒有符合書名、作者或類別的作品。' : '目前沒有已上架的作品。';
    empty.querySelector('[data-shelf-reset]').hidden = !filtered;
  }

  function jumpTo(id) {
    var target = document.getElementById(id);
    if (!target || target.hidden) return false;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({preventScroll: true});
    target.scrollIntoView({block: 'start'});
    return true;
  }

  function jumpFromLocation() {
    var match = location.hash.match(/^(?:#\/)?#(shelf-heading|latest-updates)$/);
    if (match) jumpTo(match[1]);
  }

  function showMobileResults(filters) {
    var shelf = filters.closest('.home-catalog');
    var bounds = shelf.getBoundingClientRect();
    var page = document.documentElement;
    var inset = (parseFloat(getComputedStyle(filters).scrollMarginTop) || 0) +
      (parseFloat(getComputedStyle(page).scrollPaddingBlockStart) || 0);
    var beforeFilters = filters.getBoundingClientRect().top - bounds.top;
    var afterShelf = page.scrollHeight - (window.scrollY + bounds.bottom);
    // Keep the filter buttons at the same scroll position even with one result or none.
    var minHeight = Math.max(0, Math.ceil(page.clientHeight - inset + beforeFilters - afterShelf));
    shelf.style.setProperty('--mobile-shelf-min-height', minHeight + 'px');
    filters.scrollIntoView({block: 'start', behavior: 'instant'});
  }

  function initFacade() {
    var main = document.getElementById('main-inner');
    if (!main) return;
    updateShelf();
    new MutationObserver(updateShelf).observe(main, {childList: true});
    window.addEventListener('scroll', function () { if (currentShelf && !restoring) scheduleShelfSave(); }, {passive: true});
    window.addEventListener('pagehide', function () {
      // WebKit can expose the destination entry during pagehide, then lose it on reload.
      var destination = history.state?.nightPagesShelf;
      if (!currentShelf && destination && destination.address !== shelfAddress()) {
        try { sessionStorage.setItem(returnKey, JSON.stringify(destination)); } catch (_) {}
      }
      saveShelf(true);
    }, true);
    function restoreCurrent() {
      var shelf = document.querySelector('.home-catalog');
      if (shelf) { restoreShelf(shelf); updateShelf(); }
    }
    window.addEventListener('pageshow', function (event) { if (event.persisted) restoreCurrent(); });
    window.addEventListener('popstate', restoreCurrent);
    document.addEventListener('nightpages:readingchange', updateShelf);
    document.addEventListener('toggle', function (event) {
      if (event.target.matches('.reading-picker')) { updateShelf(); scheduleShelfSave(); }
      if (event.target.matches('.catalog-options[open]')) {
        document.querySelectorAll('.catalog-options[open]').forEach(function (item) { if (item !== event.target) item.open = false; });
      }
    }, true);
    document.addEventListener('keydown', function (event) {
      var menu = event.target.closest('.catalog-options[open]');
      if (menu && event.key === 'Escape') {
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    });
    document.addEventListener('change', function (event) {
      if (event.target.matches('[data-picker-by], [data-picker-limit]')) { updateShelf(); scheduleShelfSave(); }
    });
    document.addEventListener('input', function (event) {
      if (!event.target.matches('[data-shelf-search]')) return;
      shelfQuery = event.target.value;
      updateShelf();
      scheduleShelfSave();
    });
    document.addEventListener('click', function (event) {
      if (event.target.closest('a[href], [data-action="show-age"], [data-action="hide-age"]')) saveShelf();
    }, true);
    document.addEventListener('click', function (event) {
      if (!event.target.closest('.catalog-options, dialog')) {
        document.querySelectorAll('.catalog-options[open]').forEach(function (menu) { menu.open = false; });
      }
      var relax = event.target.closest('[data-picker-relax-time]');
      if (relax) {
        var limit = relax.closest('.reading-picker').querySelector('[data-picker-limit]');
        limit.value = '';
        updateShelf();
        limit.focus({preventScroll:true});
        scheduleShelfSave();
        return;
      }
      var reset = event.target.closest('[data-picker-reset], [data-shelf-reset]');
      if (reset) {
        var shelf = reset.closest('.home-catalog');
        var author = shelf.querySelector('[data-picker-by]');
        var budget = shelf.querySelector('[data-picker-limit]');
        selectedFilter = 'all';
        shelfQuery = '';
        if (author) author.value = '';
        if (budget) budget.value = '';
        updateShelf();
        scheduleShelfSave();
        (reset.matches('[data-picker-reset]') ? author : shelf.querySelector('[data-shelf-search]')).focus();
        return;
      }
      var button = event.target.closest('[data-shelf-filter]');
      if (button) {
        selectedFilter = button.dataset.shelfFilter;
        updateShelf();
        if (window.matchMedia('(max-width: 670px)').matches) {
          showMobileResults(button.closest('.shelf-filters'));
        }
        scheduleShelfSave();
        return;
      }
      if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      var link = event.target.closest('[data-site-jump]');
      if (link && jumpTo(link.dataset.siteJump)) event.preventDefault();
    });
    window.addEventListener('hashchange', function () {
      requestAnimationFrame(function () { requestAnimationFrame(jumpFromLocation); });
    });
    jumpFromLocation();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initFacade);
  else initFacade();
})();
