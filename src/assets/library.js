/* The shelf and the share draft stay in this browser until the reader shares them. */
(function () {
  'use strict';

  const metadata = document.getElementById('nightpages-library');
  if (!metadata) return;
  const books = new Map(Object.entries(JSON.parse(metadata.textContent)));
  const ageProgress = JSON.parse(document.getElementById('nightpages-age-progress')?.textContent || '[]');
  const main = document.getElementById('main-inner');
  const single = Boolean(document.getElementById('preview-pages'));
  const root = single ? null : new URL('../', document.currentScript.src);
  const wantedKey = 'night_pages_wanted_v1';
  const followedKey = 'night_pages_followed_v1';
  const shelfVisitKey = 'night_pages_shelf_visit_v1';
  const progressPrefix = 'night_pages_read_v1:';
  const serif = '"Noto Serif TC", "Songti TC", "PMingLiU", "Microsoft JhengHei", serif';
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', {granularity: 'grapheme'}) : null;
  const closingPunctuation = /^[，。！？：；、》」』）】〕〉〗〛”’…,.!?;:]/u;
  const openingPunctuation = /[（《「『【〔〈〖〚“‘]$/u;
  const recommendationLimit = 64;
  const backupFormat = 'nightpages-library';
  const backupLimit = 512 * 1024;
  const temporary = new Map();
  const cachedChoices = new Map();
  const unreadable = new Set();
  const damagedChoices = new Set();
  let progressKeysReadable = true;
  let writable = true;
  let active = null;
  let preferredShelf = null;
  let qrLoader;
  let logoLoader;
  const fallbackModals = [];
  const mutedBackground = new Map();
  const checkingAgePrivacy = new WeakSet();

  try {
    const probe = wantedKey + ':probe';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
  } catch (_) {
    writable = false;
  }

  function readRaw(key) {
    try {
      const raw = localStorage.getItem(key);
      unreadable.delete(key);
      return raw;
    } catch (error) {
      unreadable.add(key);
      throw error;
    }
  }

  function validChoice(key, value) {
    const strings = list => Array.isArray(list) && list.every(item => typeof item === 'string');
    if (key === wantedKey) return strings(value);
    return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(strings));
  }

  function stored(key) {
    let raw;
    try { raw = readRaw(key); } catch (_) { return cachedChoices.get(key) ?? null; }
    let value = null;
    try { value = JSON.parse(raw); } catch (_) {}
    if (key === wantedKey || key === followedKey) {
      if (raw !== null && !validChoice(key, value)) damagedChoices.add(key);
      else damagedChoices.delete(key);
      cachedChoices.set(key, value);
    }
    return value;
  }

  function saveChoice(key, slug, selected, current) {
    const changes = temporary.get(key) || new Map();
    changes.delete(slug);
    changes.set(slug, selected);
    temporary.set(key, changes);
    if (unreadable.has(key) || damagedChoices.has(key)) return;
    const value = key === wantedKey ? wantedBooks(current) : Object.fromEntries(followedBooks(current));
    try {
      localStorage.setItem(key, JSON.stringify(value));
      cachedChoices.set(key, value);
      temporary.delete(key);
      writable = true;
    } catch (_) {
      writable = false;
    }
  }

  function storageMessage() {
    if (damagedChoices.size) {
      const lists = [];
      if (damagedChoices.has(wantedKey)) lists.push('想讀清單');
      if (damagedChoices.has(followedKey)) lists.push('追蹤清單');
      return '本機' + lists.join('與') + '已損壞。受損清單的變更只在本頁有效，可從備份復原。';
    }
    if (unreadable.size || !progressKeysReadable) return '無法讀取本機書單。仍可在本頁暫存，離開時會清除。';
    if (!writable) return '本機儲存不可用於寫入。原有書單仍會顯示，今次的變更只在本頁有效。';
    if (temporary.size) return '尚未儲存的書單變更只在本頁有效。';
    return '';
  }

  function rememberShelf(mode) {
    preferredShelf = mode;
    try { sessionStorage.setItem(shelfVisitKey, mode); } catch (_) {}
  }

  function takePreferredShelf() {
    let mode = preferredShelf;
    preferredShelf = null;
    try {
      mode = mode || sessionStorage.getItem(shelfVisitKey);
      sessionStorage.removeItem(shelfVisitKey);
    } catch (_) {}
    return mode === 'wanted' || mode === 'followed' ? mode : null;
  }

  function wantedBooks(saved = stored(wantedKey)) {
    const list = new Set(Array.isArray(saved) ? saved.filter(slug => typeof slug === 'string') : []);
    const added = [];
    for (const [slug, wanted] of temporary.get(wantedKey) || []) {
      list.delete(slug);
      if (wanted) added.push(slug);
    }
    return [...added.reverse(), ...list];
  }

  function setWanted(slug) {
    const current = stored(wantedKey);
    saveChoice(wantedKey, slug, !wantedBooks(current).includes(slug), current);
    refreshChoices();
  }

  function followedBooks(saved = stored(followedKey)) {
    const followed = new Map(saved && typeof saved === 'object' && !Array.isArray(saved)
      ? Object.entries(saved).filter(entry => Array.isArray(entry[1])) : []);
    for (const [slug, known] of temporary.get(followedKey) || []) {
      if (!known) followed.delete(slug);
      else if (!followed.has(slug)) followed.set(slug, known);
    }
    return followed;
  }

  function setFollowed(slug, known) {
    saveChoice(followedKey, slug, known, stored(followedKey));
    refreshReading();
  }

  function newChapters(slug, book, known) {
    if (!book.serial || !book.chapters || !known) return [];
    const seen = new Set(known);
    return book.chapters.filter(([chapter]) => !seen.has(chapter) && stored(progressPrefix + slug + ':' + chapter)?.read !== true);
  }

  function bookLink(slug, chapter, intent = 'resume') {
    const route = 'books/' + slug + '/' + (chapter ? chapter + '/' : '');
    const query = chapter ? '?' + intent + '=1' : '';
    if (single) return '#/' + route + query;
    return new URL(route + 'index.html' + query, root).href;
  }

  function coverSource(cover) {
    if (!single) return new URL('assets/covers/' + cover, root).href;
    const token = /^var\((--preview-cover-[0-9]+)\)$/.exec(cover);
    return token ? inlineImage(token[1]) : '';
  }

  function inlineImage(variable) {
    const css = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
    return /^url\(["']?(data:[^"')]+)["']?\)$/.exec(css)?.[1] || '';
  }

  function readingSummary(slug, book, progressKeys) {
    const chapters = new Map(book.chapters);
    const states = new Map();
    const prefix = progressPrefix + slug + ':';
    for (const key of progressKeys) {
      if (!key.startsWith(prefix)) continue;
      const chapter = key.slice(prefix.length);
      if (chapters.has(chapter)) states.set(chapter, stored(key));
    }
    let last = stored(progressPrefix + 'last:' + slug);
    if (!last || !chapters.has(last.chapter) || !Number.isFinite(last.updatedAt) || last.updatedAt < 0) {
      // Older or manually marked progress may have no valid last-chapter record.
      last = null;
      for (const chapter of chapters.keys()) {
        const value = states.get(chapter);
        if (!value || !(value.read || value.manualUnread || value.locator || value.above || Number.isFinite(value.position))) continue;
        const updatedAt = Number.isFinite(value.updatedAt) ? value.updatedAt : 0;
        if (!last || updatedAt >= last.updatedAt) last = {chapter, updatedAt};
      }
    }
    if (!last) return null;

    const slugs = [...chapters.keys()];
    const readChapterNumbers = slugs.flatMap((chapter, index) => states.get(chapter)?.read === true ? [index + 1] : []);
    const lastIndex = slugs.indexOf(last.chapter);
    const unread = chapter => states.get(chapter)?.read !== true;
    const lastRead = states.get(last.chapter)?.read === true;
    const forward = lastRead && slugs.slice(lastIndex + 1).find(unread);
    const missed = lastRead && !forward && slugs.slice(0, lastIndex).find(unread);
    const next = forward || missed;
    return {last, title: chapters.get(last.chapter), read: readChapterNumbers.length, readChapterNumbers,
      total: chapters.size, next, missed, nextTitle: chapters.get(next)};
  }

  function chapterAction(slug, chapter, title, startLabel, resumeLabel) {
    const state = backupState(stored(progressPrefix + slug + ':' + chapter));
    const resume = Boolean(state.locator || state.above || fraction(state.position) || fraction(state.fraction));
    const percent = state.read ? 1 : state.fraction ?? state.position ?? 0;
    return {chapter, title, resume, fraction: percent, label: resume ? resumeLabel : startLabel,
      href: bookLink(slug, chapter, resume ? 'resume' : 'start')};
  }

  function readingAction(slug, book, reading) {
    const fresh = newChapters(slug, book, followedBooks().get(slug));
    if (reading.next) {
      const isNew = fresh.some(([chapter]) => chapter === reading.next);
      const labels = reading.missed ? ['補讀', '接續補讀'] : isNew ? ['讀新章', '接續新章'] : ['讀下一章', '接續下一章'];
      return chapterAction(slug, reading.next, reading.nextTitle, ...labels);
    }
    const [chapter, title] = [reading.last.chapter, reading.title];
    if (fresh.some(([freshChapter]) => freshChapter === chapter)) return chapterAction(slug, chapter, title, '讀新章', '接續新章');
    const label = reading.read === reading.total ? '回到上次位置' : '繼續閱讀';
    const action = chapterAction(slug, chapter, title, label, label);
    return {...action, href: bookLink(slug, chapter)};
  }

  function readingNext(slug) {
    const book = books.get(slug);
    if (!book?.chapters?.length) return null;
    const reading = readingSummary(slug, book, savedProgressKeys());
    const action = reading ? readingAction(slug, book, reading) : chapterAction(slug, ...book.chapters[0], '開始閱讀', '繼續閱讀');
    const chapterNumber = book.chapters.findIndex(([chapter]) => chapter === action.chapter) + 1;
    const lastChapterNumber = reading ? book.chapters.findIndex(([chapter]) => chapter === reading.last.chapter) + 1 : 0;
    return {...action, chapterNumber, lastChapterNumber, readChapterNumbers: reading?.readChapterNumbers || [],
      completed: Boolean(reading && reading.read === reading.total)};
  }

  function readingLabel(label, book, title) {
    return label + '《' + book.title + '》，' + title;
  }

  function setReadingLink(control, book, action) {
    control.href = action.href;
    control.setAttribute('aria-label', readingLabel(action.label, book, action.title));
  }

  function previousLink(slug, book, reading, classes) {
    const back = link('回到上次位置', classes, bookLink(slug, reading.last.chapter));
    back.setAttribute('aria-label', readingLabel(back.textContent, book, reading.title));
    return back;
  }

  function savedProgressKeys() {
    try {
      const keys = Object.keys(localStorage).filter(key => key.startsWith(progressPrefix));
      progressKeysReadable = true;
      return keys;
    } catch (_) {
      progressKeysReadable = false;
      return [];
    }
  }

  function node(tag, classes, content) {
    const element = document.createElement(tag);
    if (classes) element.className = classes;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function button(label, classes) {
    const element = node('button', classes, label);
    element.type = 'button';
    return element;
  }

  function link(label, classes, href) {
    const element = node('a', classes, label);
    element.href = href;
    return element;
  }

  function announce(message) {
    let status = document.getElementById('library-announcement');
    if (!status) {
      status = node('div', 'library-sr-only');
      status.id = 'library-announcement';
      status.setAttribute('role', 'status');
      document.body.append(status);
    }
    status.textContent = message;
  }

  function refreshChoices() {
    const list = wantedBooks();
    document.querySelectorAll('[data-library-wanted]').forEach(control => {
      const slug = control.dataset.libraryWanted;
      const wanted = list.includes(slug);
      control.setAttribute('aria-pressed', String(wanted));
      control.textContent = wanted ? control.hasAttribute('data-library-finished') ? '移出想讀' : '已加入想讀' : '想讀';
      control.setAttribute('aria-label', control.textContent + '《' + books.get(slug).title + '》');
    });
    const followed = followedBooks();
    const updates = new Map();
    for (const [slug, known] of followed) {
      if (books.has(slug)) updates.set(slug, newChapters(slug, books.get(slug), known).length);
    }
    const updatedBooks = [...updates.values()].filter(Boolean).length;
    const news = main.querySelector('[data-library-news]');
    if (news) {
      news.textContent = updatedBooks ? updatedBooks + ' 部有新章' : '';
      news.hidden = !updatedBooks;
    }
    document.querySelectorAll('[data-library-follow]').forEach(control => {
      const slug = control.dataset.libraryFollow;
      const count = updates.get(slug);
      const tracked = followed.has(slug);
      const menu = control.classList.contains('library-follow-menu');
      if (!menu) control.setAttribute('aria-pressed', String(tracked));
      const label = count ? '新章 ' + count : tracked ? '已追蹤' : menu ? '追蹤' : '追蹤連載';
      control.textContent = label + (menu ? ' / RSS' : '');
      control.setAttribute('aria-label', control.textContent + '《' + books.get(slug).title + '》');
    });
    main.querySelectorAll('.library-home-wait .library-wait-status').forEach(status => {
      status.textContent = '目前篇章已讀完' + (followed.has(status.dataset.book) ? ' · 已追蹤' : '');
    });
    document.querySelectorAll('.library-storage-message').forEach(status => {
      status.textContent = storageMessage();
      status.hidden = !status.textContent;
    });
  }

  function addWanted(container, slug) {
    if (!books.has(slug) || container.querySelector('[data-library-wanted]')) return;
    const control = button('想讀', 'library-button library-wanted');
    control.dataset.libraryWanted = slug;
    control.addEventListener('click', () => {
      setWanted(slug);
      const added = wantedBooks().includes(slug);
      if (added) rememberShelf('wanted');
      const message = (added ? '已加入想讀《' : '已移出想讀《') + books.get(slug).title + '》';
      feedback(message + (storageMessage() ? '。' + storageMessage() : ''));
    });
    container.append(control);
  }

  function addFollow(container, slug, menu = false) {
    const book = books.get(slug);
    if (!book?.serial || !book.chapters || container.querySelector('[data-library-follow]')) return;
    const control = button('追蹤連載', 'library-button library-follow' + (menu ? ' library-follow-menu' : ''));
    control.dataset.libraryFollow = slug;
    control.setAttribute('aria-haspopup', 'dialog');
    control.addEventListener('click', () => {
      if (menu || followedBooks().has(slug)) {
        openFollow(control, slug, book);
      } else {
        setFollowed(slug, book.chapters.map(([chapter]) => chapter));
        rememberShelf('followed');
        feedback('已追蹤《' + book.title + '》。回訪時提示新章，沒有推播。' + storageMessage());
      }
    });
    container.append(control);
  }

  function feedback(message) {
    announce(message);
    const toast = document.getElementById('app-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('toast--visible');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => toast.classList.remove('toast--visible'), 3500);
  }

  function addRss(container, book) {
    if (!book?.feedURL || container.querySelector('.library-rss')) return;
    const control = button('RSS 訂閱', 'library-button library-rss');
    control.setAttribute('aria-haspopup', 'dialog');
    control.addEventListener('click', () => openRss(control, book));
    container.append(control);
  }

  function openRss(trigger, book) {
    const hosted = root?.href === new URL('../', book.feedURL).href;
    const sentence = hosted ? '把網址加入 RSS 閱讀器即可訂閱，無需登入。'
      : '這是本機預覽。網址在正式發布後才可加入站外 RSS 閱讀器，無需登入。';
    const session = openDialog(trigger, '訂閱《' + book.title + '》', sentence, 'library-rss-dialog');
    const field = node('input', 'library-copy-field');
    field.value = book.feedURL;
    field.readOnly = true;
    field.setAttribute('aria-label', 'RSS 訂閱網址');
    const status = node('p', 'library-card-status');
    status.setAttribute('role', 'status');
    const actions = node('div', 'library-card-actions');
    const copy = button('複製 RSS 網址', 'library-button library-download');
    copy.addEventListener('click', () => copyText(book.feedURL, field, status, '已複製 RSS 網址。'));
    actions.append(copy);
    if (hosted) actions.append(link('開啟 RSS', 'library-button', book.feedURL));
    session.dialog.append(field, actions, status);
    session.show();
  }

  function clearReading(booksToClear) {
    const results = booksToClear.map(slug => window.NightPagesProgress.clearBook(slug));
    refreshReading();
    return results.every(Boolean);
  }

  function addPrivacy(anchor, slug, title) {
    if (!window.NightPagesProgress?.clearBook || !slug || main.querySelector('.library-privacy')) return;
    const area = node('div', 'library-privacy');
    const control = button('清除本書閱讀進度', 'library-button');
    control.setAttribute('aria-haspopup', 'dialog');
    area.append(control);
    if (anchor.classList.contains('reading-state-actions')) anchor.append(area);
    else anchor.after(area);
    control.addEventListener('click', () => {
      const session = openDialog(control, '清除本書閱讀進度',
        '這會移除此瀏覽器內《' + title + '》的上次閱讀位置和已讀紀錄。想讀、追蹤和離線副本仍可使用。',
        'library-privacy-dialog');
      const actions = node('div', 'library-card-actions');
      const cancel = button('取消', 'library-button');
      const confirm = button('確認清除進度', 'library-button library-danger');
      const status = node('p', 'library-card-status');
      status.setAttribute('role', 'status');
      cancel.addEventListener('click', () => session.dialog.close());
      confirm.addEventListener('click', () => {
        if (clearReading([slug])) {
          session.dialog.close();
          feedback('已清除《' + title + '》的閱讀進度。');
        } else {
          status.textContent = '瀏覽器無法清除所有閱讀進度，請先檢查網站儲存權限。';
        }
      });
      actions.append(cancel, confirm);
      session.dialog.append(actions, status);
      session.show();
    });
  }

  async function confirmAgePrivacy(event) {
    const trigger = event.target.closest('[data-action="hide-age"], [data-action="decline-age"]');
    if (!trigger || trigger.dataset.libraryAgeBypass || !ageProgress.length) return;
    const progress = window.NightPagesProgress;
    const offline = !single && navigator.serviceWorker && window.NightPagesOffline;
    let affected = ageProgress.filter(slug => progress?.hasBook?.(slug));
    if (!affected.length && !offline?.status) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (checkingAgePrivacy.has(trigger)) return;
    checkingAgePrivacy.add(trigger);
    trigger.setAttribute('aria-busy', 'true');
    const checks = offline?.status ? await Promise.allSettled(ageProgress.map(async slug => ({slug, ...(await offline.status(slug))}))) : [];
    checkingAgePrivacy.delete(trigger);
    trigger.removeAttribute('aria-busy');
    if (!trigger.isConnected) return;
    affected = ageProgress.filter(slug => progress?.hasBook?.(slug));
    const copies = checks.flatMap(result => result.status === 'fulfilled' && result.value.count > 0 ? [result.value] : []);
    const unknown = checks.some(result => result.status === 'rejected');
    const hide = () => {
      trigger.dataset.libraryAgeBypass = 'true';
      trigger.click();
      delete trigger.dataset.libraryAgeBypass;
    };
    if (!affected.length && !copies.length && !unknown) { hide(); return; }
    const information = [];
    if (affected.length) information.push('這個瀏覽器有相關作品的已讀紀錄和上次閱讀位置。');
    if (copies.length) information.push('此裝置有 ' + copies.length + ' 部相關作品的離線副本，共 ' +
      copies.reduce((sum, copy) => sum + copy.count, 0) + ' 頁。直接隱藏會保留離線副本。');
    if (unknown) information.push('目前無法確認所有離線副本。');
    const session = openDialog(trigger, '重新隱藏 18+ 內容',
      information.join(' '), 'library-privacy-dialog');
    const actions = node('div', 'library-card-actions');
    const keep = button(affected.length ? '保留進度並隱藏' : '只隱藏', 'library-button');
    const status = node('p', 'library-card-status');
    status.setAttribute('role', 'status');
    const finish = () => {
      session.dialog.close();
      hide();
    };
    keep.addEventListener('click', finish);
    actions.append(keep);
    const addRemoval = (label, removeProgress, removeCopies) => {
      const control = button(label, 'library-button library-danger');
      control.addEventListener('click', async () => {
        const controls = actions.querySelectorAll('button');
        for (const item of controls) item.disabled = true;
        if (removeCopies) {
          status.textContent = '正在清除離線副本。';
          const removed = await Promise.allSettled(copies.map(async ({slug}) => {
            await offline.clearBook(slug);
            return (await offline.status(slug))?.count === 0;
          }));
          if (removed.some(result => result.status !== 'fulfilled' || !result.value)) {
            status.textContent = '未能確認所有離線副本已清除。可重試或選擇只隱藏。';
            for (const item of controls) item.disabled = false;
            control.focus();
            return;
          }
        }
        if (removeProgress && !clearReading(affected)) {
          status.textContent = '未能清除所有閱讀進度。可重試或選擇保留進度並隱藏。';
          for (const item of controls) item.disabled = false;
          control.focus();
          return;
        }
        if (active === session && session.dialog.open) finish();
      });
      actions.append(control);
    };
    if (affected.length) addRemoval('清除進度並隱藏', true, false);
    if (copies.length && offline?.clearBook) {
      addRemoval('清除整本離線副本並隱藏', false, true);
      if (affected.length) addRemoval('清除進度與離線副本並隱藏', true, true);
    }
    session.dialog.append(actions, status);
    session.show();
  }

  function addShare(container, slug, catalog = false) {
    const book = books.get(slug);
    if (!book?.publicURL || container.querySelector('.library-share-trigger')) return;
    const icon = container.querySelector('[data-reader-share-icon]');
    const label = icon ? '分享全書書卡' : catalog ? '分享' : '分享書卡';
    const control = button(label, 'library-button library-share-trigger' + (catalog ? ' catalog-share' : ''));
    if (catalog) control.setAttribute('aria-label', '分享《' + book.title + '》書卡');
    if (icon) control.prepend(icon.content.cloneNode(true));
    control.setAttribute('aria-haspopup', 'dialog');
    control.addEventListener('click', () => openCard(control, slug, book));
    container.append(control);
  }

  function syncFallbackBackground() {
    const top = fallbackModals[fallbackModals.length - 1];
    for (const [element, saved] of mutedBackground) {
      if (top && element !== top.backdrop && element.isConnected) continue;
      if (saved.hidden === null) element.removeAttribute('aria-hidden');
      else element.setAttribute('aria-hidden', saved.hidden);
      element.toggleAttribute('inert', saved.inert);
      mutedBackground.delete(element);
    }
    if (top) {
      for (const element of document.body.children) {
        if (element === top.backdrop || mutedBackground.has(element)) continue;
        mutedBackground.set(element, {hidden: element.getAttribute('aria-hidden'), inert: element.hasAttribute('inert')});
        element.setAttribute('aria-hidden', 'true');
        element.setAttribute('inert', '');
      }
    }
    document.body.classList.toggle('library-modal-open', Boolean(top));
  }

  function fallbackFocusables(dialog) {
    return Array.from(dialog.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]'))
      .filter(element => element.tabIndex >= 0 && !element.disabled && element.getClientRects().length);
  }

  function dialogNode(classes) {
    const native = typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';
    if (native) return node('dialog', classes);
    const dialog = node('div', classes + ' library-fallback-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const backdrop = node('div', 'library-modal-backdrop');
    const modal = {dialog, backdrop};
    dialog.showModal = () => {
      if (dialog.open) return;
      backdrop.append(dialog);
      document.body.append(backdrop);
      dialog.open = true;
      fallbackModals.push(modal);
      (dialog.querySelector('[tabindex="-1"]') || fallbackFocusables(dialog)[0])?.focus({preventScroll: true});
      syncFallbackBackground();
    };
    dialog.close = () => {
      const index = fallbackModals.indexOf(modal);
      if (index < 0) return;
      while (fallbackModals.length > index + 1) fallbackModals[fallbackModals.length - 1].dialog.close();
      fallbackModals.pop();
      dialog.open = false;
      backdrop.remove();
      syncFallbackBackground();
      dialog.dispatchEvent(new Event('close'));
    };
    return dialog;
  }

  document.addEventListener('keydown', event => {
    const top = fallbackModals[fallbackModals.length - 1];
    if (!top) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      top.dialog.close();
    }
    if (event.key !== 'Tab') return;
    const focusables = fallbackFocusables(top.dialog);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement;
    if (!focusables.includes(current) || current === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }, true);

  document.addEventListener('focusin', event => {
    const top = fallbackModals[fallbackModals.length - 1];
    if (top && !top.dialog.contains(event.target)) {
      const candidates = fallbackFocusables(top.dialog);
      candidates[0]?.focus({preventScroll: true});
    }
  });

  function openDialog(trigger, title, description, classes) {
    if (active?.dialog.contains(trigger)) trigger = active.trigger;
    if (active) active.dialog.close();
    const dialog = dialogNode('library-dialog ' + classes);
    const titleNode = node('h2', 'library-dialog-title', title);
    const close = button('關閉', 'library-button library-close');
    const caption = node('p', 'library-dialog-caption', description);
    titleNode.id = 'library-dialog-heading';
    titleNode.tabIndex = -1;
    dialog.setAttribute('aria-labelledby', titleNode.id);
    dialog.setAttribute('aria-describedby', 'library-dialog-caption');
    caption.id = 'library-dialog-caption';
    const header = node('header', 'library-dialog-header');
    header.append(titleNode, close);
    dialog.append(header, caption);
    document.body.append(dialog);

    const session = {dialog, trigger};
    active = session;
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (session.url) URL.revokeObjectURL(session.url);
      if (active === session) {
        active = null;
        if (trigger.isConnected) trigger.focus({preventScroll: true});
      }
    }, {once: true});
    session.show = () => {
      dialog.showModal();
      titleNode.focus({preventScroll: true});
    };
    return session;
  }

  function storageNotice() {
    const status = node('p', 'library-storage-message', storageMessage());
    status.hidden = !status.textContent;
    return status;
  }

  function finishedLabel(book) {
    return book.serial ? '已追平' : '已讀完';
  }

  function shelfItem(slug, book, reading, session, mode) {
    const item = node('li', 'library-item');
    if (book.thumbnail) {
      const image = node('img', 'library-item-cover');
      image.src = coverSource(book.thumbnail);
      image.alt = '';
      image.addEventListener('error', () => image.hidden = true, {once: true});
      item.append(image);
    }
    const details = node('div', 'library-item-details');
    const heading = node('h3', 'library-item-title');
    heading.append(link(book.title, '', bookLink(slug)));
    details.append(heading);
    const finished = reading && reading.read === reading.total;
    if (finished) details.append(node('span', 'library-finished', finishedLabel(book)));
    const detail = node('p', 'library-item-detail', reading ? '上次讀到 ' + reading.title : book.author);
    if (reading) detail.title = detail.textContent;
    details.append(detail);
    if (reading) {
      details.append(node('p', 'library-item-progress', '已讀 ' + reading.read + '／' + reading.total + ' ' + book.unit));
    }
    item.append(details);
    const actions = node('div', 'library-item-actions');
    if (reading) {
      const action = readingAction(slug, book, reading);
      const primary = link(action.label, 'library-button library-item-action', action.href);
      setReadingLink(primary, book, action);
      if (reading.next) primary.title = action.title;
      actions.append(primary);
      if (reading.next) actions.append(previousLink(slug, book, reading, 'library-button library-item-action'));
      if (finished && mode !== 'wanted') addRss(actions, book);
    }
    if (mode === 'wanted' || finished && wantedBooks().includes(slug)) {
      const remove = button('移出想讀', 'library-button library-item-action library-remove-wanted');
      remove.setAttribute('aria-label', '移出想讀《' + book.title + '》');
      remove.addEventListener('click', () => {
        if (wantedBooks().includes(slug)) setWanted(slug);
        if (mode === 'wanted') {
          const next = (item.nextElementSibling || item.previousElementSibling)?.querySelector('.library-item-action');
          item.remove();
          if (next) next.focus();
          else { session.refresh(); session.shelfButtons.get(mode).focus(); }
        } else {
          remove.remove();
          actions.querySelector('.library-item-action')?.focus();
        }
        announce('已移出想讀《' + book.title + '》' + (storageMessage() ? '。' + storageMessage() : ''));
      });
      actions.append(remove);
    }
    item.append(actions);
    return item;
  }

  function followActions(container, slug, book, known, onChange) {
    const updates = newChapters(slug, book, known);
    const statement = updates.length ? updates.length + ' 篇新章' : '已追蹤，暫無新章';
    if (known) container.append(node('p', 'library-follow-status', statement));
    const actions = node('div', 'library-card-actions');
    if (updates.length) {
      const [chapter, title] = updates[0];
      container.append(node('p', 'library-follow-chapter', title));
      const action = chapterAction(slug, chapter, title, '讀新章', '接續新章');
      const next = link(action.label, 'library-button library-follow-read', action.href);
      setReadingLink(next, book, action);
      actions.append(next);
    }
    const change = button(known ? '取消追蹤' : '追蹤連載', 'library-button');
    change.setAttribute('aria-label', change.textContent + '《' + book.title + '》');
    change.addEventListener('click', () => {
      setFollowed(slug, known ? null : book.chapters.map(([chapter]) => chapter));
      announce((known ? '已取消追蹤《' : '已追蹤《') + book.title + '》。' + storageMessage());
      onChange();
    });
    actions.append(change);
    addRss(actions, book);
    container.append(actions);
    return change;
  }

  function calendarFile(slug, book, day, clock) {
    const date = new Date(day + 'T' + clock + ':00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(clock) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 16) !== day + 'T' + clock) return null;
    const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
    const time = day.replace(/-/g, '') + 'T' + clock.replace(':', '') + '00';
    const title = ('回到夜行紙頁讀《' + book.title + '》').replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Night Pages//Reading Reminder//ZH', 'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT', 'UID:' + slug + '-' + time + '-' + stamp + '@nightpages', 'DTSTAMP:' + stamp, 'DTSTART:' + time,
      'DURATION:PT15M', 'SUMMARY:' + title, 'URL:' + book.publicURL,
      'BEGIN:VALARM', 'TRIGGER:-PT5M', 'ACTION:DISPLAY', 'DESCRIPTION:' + title, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'];
    const encoder = new TextEncoder();
    return lines.map(line => {
      let result = '';
      let bytes = 0;
      for (const character of line) {
        const size = encoder.encode(character).length;
        if (bytes + size > 75) { result += '\r\n '; bytes = 1; }
        result += character;
        bytes += size;
      }
      return result;
    }).join('\r\n') + '\r\n';
  }

  function followReminder(session, slug, book) {
    const details = node('details', 'library-reminder');
    details.append(node('summary', '', '加到我的行事曆'));
    const form = node('form', 'library-reminder-form');
    const day = node('input', 'library-copy-field');
    day.type = 'date';
    day.placeholder = 'YYYY-MM-DD';
    const clock = node('input', 'library-copy-field');
    clock.type = 'time';
    clock.placeholder = 'HH:MM';
    clock.value = '20:00';
    const dayLabel = node('label', '', '回訪日期');
    const clockLabel = node('label', '', '當地時間');
    dayLabel.append(day);
    clockLabel.append(clock);
    const hint = node('p', 'library-dialog-caption', '日期、時間和書名會寫入下載檔，可匯入你選的行事曆。');
    const submit = button('下載行事曆提醒', 'library-button');
    submit.type = 'submit';
    const status = node('p', 'library-card-status');
    status.setAttribute('role', 'status');
    form.append(dayLabel, clockLabel, hint, submit, status);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const content = calendarFile(slug, book, day.value, clock.value);
      if (!content) { status.textContent = '請輸入有效的日期和時間。'; return; }
      if (session.url) URL.revokeObjectURL(session.url);
      session.url = URL.createObjectURL(new Blob([content], {type: 'text/calendar;charset=utf-8'}));
      const file = link('', '', session.url);
      file.download = 'nightpages-' + slug + '.ics';
      form.append(file);
      file.click();
      file.remove();
      status.textContent = '已建立行事曆提醒檔。';
    });
    details.append(form);
    return details;
  }

  function openFollow(trigger, slug, book) {
    const session = openDialog(trigger, '追蹤《' + book.title + '》', '下次回到夜行紙頁時，書架和我的書單會提示新章。追蹤只存於本機，沒有推播。', 'library-follow-dialog');
    const contents = node('div', 'library-follow-content');
    const reminder = book.publicURL && followReminder(session, slug, book);
    session.dialog.append(storageNotice(), contents);
    if (reminder) session.dialog.append(reminder);
    session.refresh = (focus = false) => {
      contents.replaceChildren();
      const known = followedBooks().get(slug);
      if (reminder) reminder.hidden = !known;
      const change = followActions(contents, slug, book, known, () => session.refresh(true));
      if (focus) change.focus();
    };
    session.refresh();
    session.show();
  }

  function readingEntries() {
    const keys = savedProgressKeys();
    return [...books].filter(([, book]) => book.chapters)
      .map(([slug, book]) => ({slug, book, reading: readingSummary(slug, book, keys)}))
      .filter(item => item.reading).sort((a, b) => b.reading.last.updatedAt - a.reading.last.updatedAt);
  }

  function record(value, keys) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).every(key => keys.includes(key)));
  }

  function fraction(value) { return Number.isFinite(value) && value >= 0 && value <= 1; }
  function timestamp(value) { return Number.isSafeInteger(value) && value >= 0; }
  function blockHash(value) { return typeof value === 'string' && /^[0-9a-f]{8}$/.test(value); }

  function backupState(value) {
    const state = {};
    if (value?.read === true) state.read = true;
    if (value?.manualUnread === true && !state.read) state.manualUnread = true;
    if (timestamp(value?.updatedAt)) state.updatedAt = value.updatedAt;
    if (value?.version === 2) state.version = 2;
    if (fraction(value?.position)) state.position = value.position;
    if (fraction(value?.fraction)) state.fraction = value.fraction;
    const locator = value?.locator;
    if (Number.isSafeInteger(locator?.index) && locator.index >= 0 && blockHash(locator.hash) && fraction(locator.offset)) {
      state.locator = {index: locator.index, hash: locator.hash, offset: locator.offset};
      for (const side of ['before', 'after']) {
        if (locator[side] === '' || blockHash(locator[side])) state.locator[side] = locator[side];
      }
    }
    if (fraction(value?.above?.ratio)) state.above = {ratio: value.above.ratio};
    return state;
  }

  function validBackupState(value, timeLimit, existing = false) {
    const fields = ['read', 'manualUnread', 'updatedAt', 'version', 'position', 'fraction', 'locator', 'above'];
    if (!value || typeof value !== 'object' || Array.isArray(value) || (!existing && !record(value, fields))) return false;
    if (['read', 'manualUnread'].some(key => key in value && typeof value[key] !== 'boolean') || value.read && value.manualUnread) return false;
    if ('updatedAt' in value && (!timestamp(value.updatedAt) || value.updatedAt > timeLimit)) return false;
    if ('version' in value && value.version !== 2 && !(existing && value.version === 1) ||
      ['position', 'fraction'].some(key => key in value && !fraction(value[key]))) return false;
    const clean = backupState(value);
    if ('locator' in value && (!record(value.locator, ['index', 'hash', 'offset', 'before', 'after']) || !clean.locator ||
      ['before', 'after'].some(key => key in value.locator && !(key in clean.locator)))) return false;
    if ('above' in value && (!record(value.above, ['ratio']) || !clean.above)) return false;
    return existing || hasBackupProgress(clean);
  }

  function hasBackupProgress(state) {
    return Boolean(state.read || state.manualUnread || state.locator || state.above || fraction(state.position) || fraction(state.fraction));
  }

  function checkBackup(value) {
    const timeLimit = Date.now() + 86400000;
    if (!record(value, ['format', 'version', 'books']) || value.format !== backupFormat || value.version !== 1 ||
      !Array.isArray(value.books) || value.books.length > books.size) return false;
    const slugs = new Set();
    return value.books.every(item => {
      if (!record(item, ['slug', 'wanted', 'followed', 'last', 'progress'])) return false;
      const book = books.get(item.slug);
      if (!book?.chapters || slugs.has(item.slug) || 'wanted' in item && item.wanted !== true) return false;
      slugs.add(item.slug);
      const allowed = new Set(book.chapters.map(([chapter]) => chapter));
      if ('followed' in item && (!book.serial || !Array.isArray(item.followed) || item.followed.length > allowed.size ||
        new Set(item.followed).size !== item.followed.length || item.followed.some(chapter => !allowed.has(chapter)))) return false;
      const used = new Set();
      if (!Array.isArray(item.progress) || item.progress.length > allowed.size || !item.progress.every(entry => {
        if (!record(entry, ['chapter', 'state']) || !allowed.has(entry.chapter) || used.has(entry.chapter) ||
          !validBackupState(entry.state, timeLimit)) return false;
        used.add(entry.chapter);
        return true;
      })) return false;
      return !('last' in item) || record(item.last, ['chapter', 'updatedAt']) && used.has(item.last.chapter) &&
        timestamp(item.last.updatedAt) && item.last.updatedAt <= timeLimit;
    });
  }

  function createBackup() {
    const skipped = [];
    const timeLimit = Date.now() + 86400000;
    const read = (key, description, valid) => {
      const raw = readRaw(key);
      if (raw === null) return null;
      try {
        const value = JSON.parse(raw);
        if (valid(value)) return value;
      } catch (_) {}
      skipped.push(description);
      return null;
    };
    const savedWanted = read(wantedKey, '想讀清單', Array.isArray) || [];
    if (savedWanted.some(slug => typeof slug !== 'string')) skipped.push('想讀清單中的無效項目');
    const wanted = new Set(savedWanted);
    const followed = read(followedKey, '追蹤清單', value => value && typeof value === 'object' && !Array.isArray(value)) || {};
    const data = {format: backupFormat, version: 1, books: []};
    for (const [slug, book] of books) {
      if (!book.chapters) continue;
      const title = '《' + book.title + '》';
      const item = {slug, progress: []};
      if (wanted.has(slug)) item.wanted = true;
      const chapters = new Map(book.chapters);
      if (book.serial && Object.hasOwn(followed, slug)) {
        const known = followed[slug];
        const valid = Array.isArray(known) ? known.filter(chapter => chapters.has(chapter)) : [];
        if (valid.length || Array.isArray(known) && !known.length) item.followed = [...new Set(valid)];
        if (!Array.isArray(known) || valid.length < known.length) skipped.push(title + '的追蹤紀錄有無效項目');
      }
      for (const [chapter, name] of chapters) {
        const saved = read(progressPrefix + slug + ':' + chapter, title + ' ' + name,
          value => validBackupState(value, timeLimit, true));
        if (!saved) continue;
        const state = backupState(saved);
        if (hasBackupProgress(state)) item.progress.push({chapter, state});
      }
      const last = read(progressPrefix + 'last:' + slug, title + '的上次閱讀位置', value =>
        timestamp(value?.updatedAt) && value.updatedAt <= timeLimit && item.progress.some(entry => entry.chapter === value.chapter));
      if (last) item.last = {chapter: last.chapter, updatedAt: last.updatedAt};
      if (item.wanted || item.followed || item.progress.length) data.books.push(item);
    }
    return {data, skipped};
  }

  function mergeProgress(local, incoming) {
    const previous = backupState(local);
    const saved = backupState(incoming);
    const hasPosition = state => state.locator || state.above || fraction(state.position) || fraction(state.fraction);
    const useSaved = hasPosition(saved) && (!hasPosition(previous) || (saved.updatedAt ?? 0) > (previous.updatedAt ?? 0));
    const result = {...(useSaved ? saved : previous)};
    delete result.read;
    delete result.manualUnread;
    if (previous.manualUnread) result.manualUnread = true;
    else if (previous.read || saved.read) result.read = true;
    else if (saved.manualUnread && !hasPosition(previous)) result.manualUnread = true;
    return result;
  }

  function restoreBackup(data) {
    let writes = 0;
    const repaired = [];
    const failed = [];
    const update = (key, label, valid, merge) => {
      let damaged = false;
      try {
        const raw = readRaw(key);
        let current = null;
        if (raw !== null) {
          try { current = JSON.parse(raw); } catch (_) { damaged = true; }
          damaged ||= !valid(current);
        }
        const next = merge(current);
        if (damaged || JSON.stringify(current) !== JSON.stringify(next)) {
          localStorage.setItem(key, JSON.stringify(next));
          writes++;
          if (damaged) repaired.push(label);
        }
        if (key === wantedKey || key === followedKey) {
          damagedChoices.delete(key);
          cachedChoices.set(key, next);
          temporary.delete(key);
          writable = true;
        }
        return true;
      } catch (_) {
        failed.push(damaged ? label + '（本機紀錄損壞）' : label);
        return false;
      }
    };
    for (const item of data.books) {
      const book = books.get(item.slug);
      const chapters = new Map(book.chapters);
      const title = '《' + book.title + '》';
      const savedChapters = new Set();
      for (const {chapter, state} of item.progress) {
        if (update(progressPrefix + item.slug + ':' + chapter, title + ' ' + chapters.get(chapter),
          value => validBackupState(value, Date.now() + 86400000, true), current => mergeProgress(current, state))) savedChapters.add(chapter);
      }
      if (item.last) {
        const label = title + '的上次閱讀位置';
        if (!savedChapters.has(item.last.chapter)) {
          failed.push(label + '（章節紀錄未能儲存）');
          continue;
        }
        const validLast = value => timestamp(value?.updatedAt) && chapters.has(value.chapter);
        update(progressPrefix + 'last:' + item.slug, label, validLast,
          current => validLast(current) && current.updatedAt >= item.last.updatedAt ? current : item.last);
      }
    }
    const wanted = data.books.filter(item => item.wanted).map(item => item.slug);
    if (wanted.length) {
      update(wantedKey, '想讀清單', value => validChoice(wantedKey, value),
        current => [...new Set([...wantedBooks(current), ...wanted])]);
    }
    if (data.books.some(item => item.followed)) {
      update(followedKey, '追蹤清單', value => validChoice(followedKey, value), current => {
        const merged = followedBooks(current);
        for (const [slug, known] of merged) merged.set(slug, known.filter(chapter => typeof chapter === 'string'));
        for (const item of data.books) {
          if (!item.followed) continue;
          merged.set(item.slug, [...new Set([...(merged.get(item.slug) || []), ...item.followed])]);
        }
        return Object.fromEntries(merged);
      });
    }
    return {writes, repaired, failed};
  }

  function openBackup(trigger) {
    const session = openDialog(trigger, '備份與恢復書單',
      '備份收錄瀏覽器已儲存的公開作品想讀、追蹤和閱讀位置。檔案會留在你的裝置，請自行保管。', 'library-backup');
    const {dialog} = session;
    const actions = node('div', 'library-card-actions');
    const download = button('下載備份', 'library-button');
    actions.append(download);
    const warning = node('details', 'library-backup-warning');
    warning.hidden = true;
    const warningTitle = node('summary');
    const warnings = node('ul');
    warning.append(warningTitle, warnings);
    const restore = node('div', 'library-backup-restore');
    const pick = button('選取備份檔案', 'library-button');
    const selected = node('span', 'library-backup-filename');
    const field = node('input');
    field.type = 'file';
    field.accept = '.json,application/json';
    field.setAttribute('aria-label', '選取備份 JSON 檔案');
    field.hidden = true;
    pick.addEventListener('click', () => field.click());
    restore.append(pick, selected, field);
    const preview = node('p', 'library-backup-preview');
    preview.setAttribute('aria-live', 'polite');
    const confirm = button('確認合併', 'library-button library-download');
    confirm.hidden = true;
    const status = node('p', 'library-card-status');
    status.setAttribute('role', 'status');
    dialog.append(actions, warning, restore, preview, confirm, status);
    let validated = null;
    let revision = 0;
    const showWarning = (label, rows) => {
      warning.hidden = !rows.length;
      warning.open = Boolean(rows.length);
      warningTitle.textContent = label;
      warnings.replaceChildren(...rows.map(value => node('li', '', value)));
    };
    download.addEventListener('click', () => {
      warning.hidden = true;
      try {
        const {data, skipped} = createBackup();
        showWarning('已略過 ' + skipped.length + ' 筆無效紀錄', skipped);
        if (!data.books.length) { status.textContent = '目前沒有可備份的有效公開作品紀錄。'; return; }
        if (!checkBackup(data)) throw new Error('Invalid backup');
        if (session.url) URL.revokeObjectURL(session.url);
        session.url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
        const file = link('', '', session.url);
        file.download = 'nightpages-library-' + new Date().toISOString().slice(0, 10) + '.json';
        dialog.append(file);
        file.click();
        file.remove();
        status.textContent = skipped.length ? '已建立備份檔案，包含其餘有效紀錄。' : '已建立備份檔案。';
      } catch (_) { status.textContent = '無法從這個瀏覽器建立有效備份。'; }
    });
    field.addEventListener('change', async () => {
      const attempt = ++revision;
      validated = null;
      confirm.hidden = true;
      warning.hidden = true;
      preview.textContent = '';
      status.textContent = '';
      const file = field.files?.[0];
      selected.textContent = file?.name || '';
      if (!file) return;
      try {
        if (file.size > backupLimit) throw new Error('File too large');
        const content = JSON.parse(await file.text());
        if (!checkBackup(content)) throw new Error('Invalid backup');
        if (attempt !== revision || active !== session) return;
        if (!content.books.length) { status.textContent = '這份備份沒有可合併的紀錄。'; return; }
        const items = content.books;
        preview.textContent = items.length + ' 部作品 · 想讀 ' + items.filter(item => item.wanted).length +
          ' 部 · 追蹤 ' + items.filter(item => item.followed).length + ' 部 · 閱讀紀錄 ' +
          items.reduce((sum, item) => sum + item.progress.length, 0) + ' 章。合併會保留此瀏覽器較新的閱讀位置和本機手動標記。';
        validated = content;
        confirm.hidden = false;
      } catch (_) {
        if (attempt === revision && active === session) status.textContent = '無法驗證這份檔案。請選擇夜行紙頁匯出的相容備份。';
      }
    });
    confirm.addEventListener('click', () => {
      if (!validated) return;
      const {writes, repaired, failed} = restoreBackup(validated);
      refreshReading();
      const repairNotice = repaired.length ? '已修復 ' + repaired.length + ' 筆損壞的本機紀錄。' : '';
      showWarning(failed.length ? '合併明細' : '已修復 ' + repaired.length + ' 筆損壞的本機紀錄',
        [...repaired.map(label => '已修復：' + label), ...failed.map(label => '未能寫入：' + label)]);
      if (failed.length) {
        status.textContent = (writes ? '部分紀錄已合併，仍有紀錄無法寫入。可用同一個檔案重試。' : '瀏覽器無法寫入待合併的紀錄。') + repairNotice;
        return;
      }
      confirm.hidden = true;
      validated = null;
      field.value = '';
      selected.textContent = '';
      preview.textContent = '';
      status.textContent = writes ? '已合併書單與閱讀紀錄。' + repairNotice : '本機已包含這份備份的紀錄。';
      pick.focus({preventScroll: true});
    });
    session.show();
  }

  function refreshHome(entries) {
    const hero = document.getElementById('last-read-hero');
    if (!hero) return;
    const available = entries || readingEntries();
    const chosen = available.find(({reading}) => reading.read < reading.total);
    const candidate = chosen && main.querySelector('.home-reading-candidate[data-book="' + chosen.slug + '"]');
    const caughtUp = !candidate && available.find(({book, reading}) => book.serial && reading.read === reading.total);
    hero.hidden = !candidate && !caughtUp;
    if (!candidate) {
      if (caughtUp && hero.querySelector('.library-home-wait')?.dataset.book === caughtUp.slug) return;
      hero.replaceChildren();
      if (caughtUp) {
        const {slug, book, reading} = caughtUp;
        const row = node('div', 'library-home-wait');
        row.dataset.book = slug;
        const heading = node('div', 'library-wait-heading');
        const status = node('span', 'library-wait-status');
        status.dataset.book = slug;
        heading.append(node('span', 'library-wait-label', '等更新'), link(book.title, 'library-wait-title', bookLink(slug)), status);
        const controls = node('div', 'library-wait-controls');
        controls.append(previousLink(slug, book, reading, 'library-home-return'));
        addFollow(controls, slug, true);
        row.append(heading, controls);
        hero.append(row);
        refreshChoices();
      }
      return;
    }
    const {slug, book, reading} = chosen;
    const action = readingAction(slug, book, reading);
    const existing = hero.querySelector('.home-resume-link');
    if (existing?.getAttribute('href') === action.href && existing.getAttribute('aria-label') === readingLabel(action.label, book, action.title)
      && hero.querySelector('.library-home-return')?.getAttribute('href') === (reading.next ? bookLink(slug, reading.last.chapter) : undefined)) return;
    hero.replaceChildren(candidate.content.cloneNode(true));
    const primary = hero.querySelector('.home-resume-link');
    if (!primary) return;
    setReadingLink(primary, book, action);
    const caption = primary.querySelector('.home-last-chapter');
    if (caption) caption.textContent = action.title;
    const label = primary.querySelector('.resume-action');
    if (label) label.textContent = action.label + ' →';
    if (reading.next) hero.append(previousLink(slug, book, reading, 'library-home-return'));
  }

  function refreshReading() {
    const entries = readingEntries();
    const bySlug = new Map(entries.map(item => [item.slug, item]));
    refreshHome(entries);
    for (const control of main.querySelectorAll('.book-reading-link[data-book], .continue-reading[data-book]')) {
      const slug = control.dataset.book;
      const book = books.get(slug);
      if (!book?.chapters) continue;
      const item = bySlug.get(slug);
      const onBookPage = control.classList.contains('book-reading-link');
      const note = onBookPage && main.querySelector('.book-resume-note');
      const actions = control.parentElement;
      const finished = item && item.reading.read === item.reading.total;
      const catalog = !onBookPage && control.closest('.catalog-item');
      const section = catalog || actions;
      const savedButton = section.querySelector('[data-library-wanted]');
      if (savedButton) {
        if (finished) savedButton.dataset.libraryFinished = '';
        else delete savedButton.dataset.libraryFinished;
      }
      const marker = catalog && catalog.querySelector('.library-catalog-finished');
      if (catalog && finished && !marker) catalog.querySelector('.catalog-heading')?.after(
        node('p', 'library-finished library-catalog-finished', finishedLabel(book)));
      if (!finished && marker) marker.remove();
      if (onBookPage) control.dataset.firstHref ||= control.getAttribute('href');
      if (actions.nextElementSibling?.classList.contains('library-secondary-return')) actions.nextElementSibling.remove();
      if (!onBookPage) control.hidden = !item;
      if (!item) {
        control.removeAttribute('aria-label');
        if (note) { note.hidden = true; note.textContent = ''; }
        if (onBookPage && control.dataset.firstHref) {
          control.setAttribute('href', control.dataset.firstHref);
          control.textContent = '開始閱讀';
        }
        continue;
      }
      const {reading} = item;
      const action = readingAction(slug, book, reading);
      setReadingLink(control, book, action);
      control.textContent = action.label;
      if (!onBookPage) {
        const arrow = node('span', 'catalog-read-arrow', ' →');
        arrow.setAttribute('aria-hidden', 'true');
        control.append(arrow);
        if (reading.next) actions.after(previousLink(slug, book, reading, 'library-home-return library-secondary-return'));
      } else if (note) {
        note.hidden = false;
        note.textContent = action.title;
        if (finished) note.prepend(node('span', 'library-finished', finishedLabel(book)));
        if (reading.next) note.append(previousLink(slug, book, reading, 'library-home-return'));
      }
    }
    refreshChoices();
    document.dispatchEvent(new Event('nightpages:readingchange'));
  }

  function openShelf(trigger) {
    const session = openDialog(trigger, '我的書單', '書單和閱讀位置只存於這個瀏覽器。', 'library-shelf');
    const {dialog} = session;
    const controls = node('div', 'library-tabs');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', '切換書單');
    const panel = node('div', 'library-shelf-panel');
    const empty = node('p', 'library-empty');
    const labels = {progress: '在讀', wanted: '想讀', followed: '追蹤', history: '閱讀紀錄'};
    const hasActive = readingEntries().some(({reading}) => reading.read < reading.total);
    const hasWanted = wantedBooks().some(slug => books.has(slug));
    const hasFollowed = [...followedBooks().keys()].some(slug => books.get(slug)?.serial);
    let mode = takePreferredShelf() || (hasActive ? 'progress' : hasWanted ? 'wanted' : hasFollowed ? 'followed' : 'progress');
    session.shelfButtons = new Map(Object.entries(labels).map(([key, label]) => {
      const tab = button(label, 'library-button');
      tab.addEventListener('click', () => { mode = key; session.refresh(); });
      controls.append(tab);
      return [key, tab];
    }));
    function listItems(entries, title) {
      if (!entries.length) return;
      if (title) panel.append(node('h3', 'library-shelf-group', title));
      const list = node('ul', 'library-list');
      list.append(...entries.map(({slug, book, reading}) => shelfItem(slug, book, reading, session, mode)));
      panel.append(list);
    }
    session.refresh = () => {
      for (const [key, tab] of session.shelfButtons) tab.setAttribute('aria-pressed', String(mode === key));
      panel.replaceChildren();
      const emptyMessages = {
        progress: '有閱讀進度的作品會在這裏出現，可從原段繼續。讀完現有篇章的作品見「閱讀紀錄」。',
        wanted: '在書架或作品頁按「想讀」，便可把作品留待下次閱讀。',
        followed: '在書架或作品頁追蹤連載，下次回訪便會提示新章。',
        history: '讀完目前收錄的篇章後，作品會在這裏出現。'
      };
      if (mode === 'wanted') {
        const saved = new Map(readingEntries().map(({slug, reading}) => [slug, reading]));
        listItems(wantedBooks().filter(slug => books.has(slug)).map(slug => ({slug, book: books.get(slug), reading: saved.get(slug)})));
      } else if (mode === 'followed') {
        const followed = [...followedBooks()].filter(([slug]) => books.get(slug)?.serial);
        if (followed.length) {
          const list = node('ul', 'library-list');
          for (const [slug, known] of followed) {
            const book = books.get(slug);
            const item = node('li', 'library-follow-item');
            const heading = node('h3', 'library-item-title');
            heading.append(link(book.title, '', bookLink(slug)));
            item.append(heading);
            followActions(item, slug, book, known, () => {
              session.refresh();
              session.shelfButtons.get('followed').focus();
            });
            list.append(item);
          }
          panel.append(list);
        }
      } else {
        const entries = readingEntries();
        if (mode === 'progress') listItems(entries.filter(({reading}) => reading.read < reading.total));
        else {
          const finished = entries.filter(({reading}) => reading.read === reading.total);
          listItems(finished.filter(({book}) => book.serial), '追平連載');
          listItems(finished.filter(({book}) => !book.serial), '已讀完目前收錄篇章');
        }
      }
      empty.hidden = panel.childElementCount > 0;
      empty.textContent = emptyMessages[mode];
    };
    const backup = button('備份與恢復', 'library-button library-backup-trigger');
    backup.setAttribute('aria-haspopup', 'dialog');
    backup.addEventListener('click', () => openBackup(backup));
    dialog.append(controls, backup, storageNotice(), panel, empty);
    session.refresh();
    session.show();
  }

  function loadImage(source) {
    if (!source) return Promise.reject(new Error('Image unavailable'));
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = source;
    });
  }

  function graphemes(value) {
    if (segmenter) return Array.from(segmenter.segment(value), entry => entry.segment);
    return value.match(/\p{Regional_Indicator}{1,2}|[^\u200d][\p{Grapheme_Extend}\p{Emoji_Modifier}]*(?:\u200d[^\u200d][\p{Grapheme_Extend}\p{Emoji_Modifier}]*)*/gu) || [];
  }

  function textLines(context, value, width) {
    const lines = [];
    let line = '';
    for (const character of graphemes(value)) {
      if (line && context.measureText(line + character).width > width) {
        const previous = graphemes(line);
        const carry = closingPunctuation.test(character) && previous.length > 1 ? previous.pop() : '';
        lines.push(previous.join('').trimEnd());
        line = carry;
      }
      line += line || character !== ' ' ? character : '';
    }
    if (line) lines.push(line.trimEnd());
    return lines;
  }

  function balancedLines(context, value, width, lineCount, maxCharacters = Infinity) {
    const units = graphemes(value);
    const ideal = context.measureText(value).width / lineCount;
    const solutions = new Map();
    function choose(start, remaining) {
      const key = start + ':' + remaining;
      if (solutions.has(key)) return solutions.get(key);
      let best;
      let line = '';
      for (let end = start; end <= units.length - remaining && end < start + maxCharacters; end++) {
        line += units[end];
        const text = line.trim();
        const size = context.measureText(text).width;
        if (size > width) break;
        const last = end === units.length - 1;
        const next = units[end + 1] === ' ' ? units[end + 2] : units[end + 1];
        if (!text || last !== (remaining === 1) || openingPunctuation.test(text) || closingPunctuation.test(next || '')) continue;
        const rest = last ? {penalty: 0, lines: []} : choose(end + 1, remaining - 1);
        if (!rest) continue;
        const breakPenalty = last || /[，。！？：；、…]$/u.test(text) || units[end + 1] === ' ' ? 0 : 2600;
        const wordPenalty = !last && /[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(units[end + 1]) ? 4200 : 0;
        const penalty = (size - ideal) ** 2 + breakPenalty + wordPenalty + rest.penalty;
        if (!best || penalty < best.penalty) best = {penalty, lines: [text, ...rest.lines]};
      }
      solutions.set(key, best);
      return best;
    }
    return choose(0, lineCount)?.lines;
  }

  function paperText(context, text, x, y, width, maxSize, minSize, weight, color) {
    context.font = weight + ' ' + maxSize + 'px ' + serif;
    const measured = context.measureText(text).width;
    const size = measured > width ? Math.max(minSize, Math.floor(maxSize * width / measured)) : maxSize;
    context.font = weight + ' ' + size + 'px ' + serif;
    context.fillStyle = color;
    context.fillText(text, x, y, width);
  }

  function shareMasthead() {
    if (logoLoader) return logoLoader;
    logoLoader = Promise.resolve().then(() => {
      if (root) return new URL('assets/masthead.webp', root).href;
      return window.NightPagesNavigation?.previewMasthead?.() || document.querySelector('.site-logo')?.getAttribute('src');
    }).then(loadImage).catch(() => null);
    return logoLoader;
  }

  function qrFor(url) {
    if (!window.qrcode && !qrLoader && root) {
      qrLoader = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL('assets/library.qrcode.js', root).href;
        script.addEventListener('load', resolve, {once: true});
        script.addEventListener('error', () => {
          script.remove();
          qrLoader = null;
          reject(new Error('QR encoder unavailable'));
        }, {once: true});
        document.head.append(script);
      });
    }
    return Promise.resolve(qrLoader).then(() => {
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      return qr;
    }).catch(() => null);
  }

  function drawQR(context, qr, portrait = false) {
    const modules = qr.getModuleCount();
    const unit = Math.floor((portrait ? 225 : 196) / (modules + 8));
    const area = (modules + 8) * unit;
    const left = (portrait ? 1160 : 1153) - area;
    const top = (portrait ? 1470 : 586) - area;
    context.fillStyle = '#ffffff';
    context.fillRect(left, top, area, area);
    context.fillStyle = '#121e2b';
    for (let row = 0; row < modules; row++) {
      for (let col = 0; col < modules; col++) {
        if (qr.isDark(row, col)) context.fillRect(left + (col + 4) * unit, top + (row + 4) * unit, unit, unit);
      }
    }
    if (!portrait) return;
    const y = top + area / 2;
    paperText(context, '掃碼', left - 153, y - 58, 109, 53, 49, 700, '#674a2f');
    paperText(context, '閱讀', left - 153, y + 2, 109, 53, 49, 700, '#674a2f');
    const x = left - 38;
    context.strokeStyle = '#98724a';
    context.lineWidth = 4;
    context.beginPath();
    context.moveTo(x - 6, y);
    context.lineTo(x + 17, y);
    context.lineTo(x + 8, y - 8);
    context.moveTo(x + 17, y);
    context.lineTo(x + 8, y + 8);
    context.stroke();
  }

  function drawBrand(context, logo, portrait = false) {
    const x = portrait ? 68 : 735;
    const y = portrait ? 1303 : 404;
    if (!logo) {
      const size = portrait ? 43 : 54;
      paperText(context, '夜行紙頁', x, y + (portrait ? 32 : 74), 285, size, size, 700, '#674a2f');
      return;
    }
    const stamp = document.createElement('canvas');
    stamp.width = logo.naturalWidth;
    stamp.height = logo.naturalHeight;
    const ink = stamp.getContext('2d');
    ink.drawImage(logo, 0, 0);
    ink.globalCompositeOperation = 'source-in';
    ink.fillStyle = '#674a2f';
    ink.fillRect(0, 0, stamp.width, stamp.height);
    if (portrait) {
      context.drawImage(stamp, x, y, 320, stamp.height * 320 / stamp.width);
      return;
    }
    // Stack the masthead emblem and wordmark in the space beside the QR code.
    const emblemWidth = Math.round(stamp.width * .32);
    const wordmarkHeight = Math.round(stamp.height * .62);
    const wordmarkWidth = stamp.width - emblemWidth;
    context.drawImage(stamp, 0, 0, emblemWidth, stamp.height, x - 6, y, 75, 75 * stamp.height / emblemWidth);
    context.drawImage(stamp, emblemWidth, Math.round(stamp.height * .21), wordmarkWidth, wordmarkHeight,
      x - 2, y + 73, 219, 219 * wordmarkHeight / wordmarkWidth);
  }

  function landscapeRecommendation(context, recommendation, width) {
    const value = recommendation.replace(/\s+/gu, ' ').trim();
    for (const size of [58, 56, 54, 52]) {
      context.font = '600 ' + size + 'px ' + serif;
      const compact = textLines(context, value, width);
      if (compact.length === 1) return compact;
      const maxLines = size > 54 ? 4 : size === 54 ? 5 : 6;
      for (let count = Math.min(compact.length, maxLines); count <= maxLines; count++) {
        const lines = balancedLines(context, value, width, count);
        if (lines) return lines;
      }
    }
    // Wide graphemes and strings of punctuation still need to fit all six lines.
    const units = graphemes(value);
    const perLine = Math.ceil(units.length / 6);
    const lines = [];
    for (let start = 0; start < units.length; start += perLine) {
      lines.push(units.slice(start, start + perLine).join(''));
    }
    const widest = Math.max(...lines.map(line => context.measureText(line).width));
    if (widest > width) context.font = '600 ' + Math.floor(52 * width / widest) + 'px ' + serif;
    return lines;
  }

  function portraitRecommendation(context, recommendation, width) {
    const value = recommendation.replace(/\s+/gu, ' ').trim();
    const characters = graphemes(value);
    const minimum = Math.max(1, Math.min(5, Math.ceil(characters.length / 15)));
    for (const limit of [width, Infinity]) {
      for (let count = minimum; count <= 5; count++) {
        const balanced = balancedLines(context, value, limit, count, 15);
        if (balanced) return balanced;
      }
    }
    for (let count = 5; count >= 1; count--) {
      const balanced = balancedLines(context, value, Infinity, count);
      if (balanced) return balanced;
    }
    return [value];
  }

  function drawPostcardScene(context, image, slug) {
    const x = 729;
    const y = 52;
    const width = 414;
    const height = 316;
    context.fillStyle = '#e3cfad';
    context.fillRect(x, y, width + 10, height + 10);
    context.fillStyle = '#fff7e5';
    context.fillRect(x + 2, y + 2, width + 6, height + 6);
    if (!image) {
      context.fillStyle = '#37484b';
      context.fillRect(x + 5, y + 5, width, height);
      return;
    }
    const scale = Math.max(width / image.width, height / image.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    const focal = {'a-lifetime-away': .56, 'before-we-became-us': .42, 'hou-lai-hai-you-ni': .41, 'who-resonates-continuation': .43,
      'who-resonates-sequel': .46, 'no-need-to-be-someone-else': .49};
    const sourceX = Math.max(0, Math.min(image.width - sourceWidth, image.width * (focal[slug] || .5) - sourceWidth / 2));
    context.drawImage(image, sourceX, (image.height - sourceHeight) / 2, sourceWidth, sourceHeight,
      x + 5, y + 5, width, height);
  }

  function drawLandscapeCard(canvas, windowArt, logo, book, slug, qr, recommendation) {
    const context = canvas.getContext('2d', {alpha: false});
    const width = 644;
    const lines = landscapeRecommendation(context, recommendation, width);
    const bodyFont = context.font;
    const offset = Math.max(0, Math.min(3, 5 - lines.length)) * 8;
    context.fillStyle = '#f7ecd7';
    context.fillRect(0, 0, 1200, 630);
    context.strokeStyle = '#b4996f';
    context.lineWidth = 1.5;
    context.strokeRect(24.5, 24.5, 1151, 581);
    drawPostcardScene(context, windowArt, slug);
    context.textBaseline = 'top';
    context.font = '700 64px ' + serif;
    const titleLines = context.measureText(book.title).width > width
      ? balancedLines(context, book.title, width, 2) || balancedLines(context, book.title, Infinity, 2) || [book.title]
      : [book.title];
    const hasLongTitle = titleLines.length > 1;
    titleLines.forEach((line, index) => paperText(context, line, 64,
      offset + (hasLongTitle ? 50 + index * 63 : 61), width, hasLongTitle ? 62 : 84, 50, 700, '#232b2c'));
    const authorY = offset + (hasLongTitle ? 181 : 160);
    paperText(context, book.author + ' 著', 66, authorY, width, 54, 30, 700, '#674a2f');
    const firstLine = offset + (hasLongTitle ? 247 : 234);
    context.fillStyle = '#a78557';
    context.fillRect(68, firstLine - 12, 93, 1.5);
    context.fillStyle = '#252d2b';
    context.font = bodyFont;
    let lineHeight = 68;
    if (lines.length >= 5) {
      const lowestInk = Math.max(...lines.map(line => context.measureText(line).actualBoundingBoxDescent ?? 56));
      lineHeight = Math.min(lines.length === 5 ? 58 : 53, Math.floor((562 - firstLine - lowestInk) / (lines.length - 1)));
    }
    lines.forEach((line, index) => context.fillText(line, 68, firstLine + index * lineHeight, width));
    if (lines.length <= 4) drawCorridorStamp(context, 68, 516, .68);
    if (qr) drawQR(context, qr);
    drawBrand(context, logo);
    if (qr) paperText(context, '掃碼閱讀', 736, 546, 208, 46, 46, 600, '#65482f');
  }

  function drawPortraitWindow(context, image, slug, expansion) {
    const x = 51, y = 51, width = 1098, height = 342 + expansion;
    context.fillStyle = '#d5be98';
    context.fillRect(x - 8, y - 8, width + 16, height + 16);
    if (image) {
      const scale = Math.max(width / image.width, height / image.height);
      const sourceWidth = width / scale, sourceHeight = height / scale;
      const focal = {'a-lifetime-away': .35, 'before-we-became-us': .43, 'going-home': .52, 'habit-of-leaving': .58,
        'hou-lai-hai-you-ni': .56, 'no-need-to-be-someone-else': .63, 'who-resonates-continuation': .64, 'who-resonates-sequel': .47};
      const sourceY = Math.max(0, Math.min(image.height - sourceHeight, image.height * (focal[slug] || .5) - sourceHeight / 2));
      context.drawImage(image, (image.width - sourceWidth) / 2, sourceY, sourceWidth, sourceHeight, x, y, width, height);
    } else {
      context.fillStyle = '#263d48';
      context.fillRect(x, y, width, height);
    }
    const sill = context.createLinearGradient(0, 393 + expansion, 0, 426 + expansion);
    sill.addColorStop(0, '#795c40');
    sill.addColorStop(.22, '#a98456');
    sill.addColorStop(1, '#ceb38b');
    context.fillStyle = sill;
    context.fillRect(43, 394 + expansion, 1114, 24);
    context.fillStyle = '#dfc79f';
    context.fillRect(43, 419 + expansion, 1114, 5);
    context.fillStyle = '#b09874';
    context.fillRect(63, 429 + expansion, 1074, 2);
  }

  function drawCorridorStamp(context, x = 416, y = 1312, scale = 1) {
    context.save();
    context.translate(x, y);
    context.scale(scale, scale);
    context.strokeStyle = '#9f8561';
    context.lineWidth = 2.7;
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(0, 88); context.lineTo(128, 40); context.lineTo(244, 87);
    context.moveTo(0, 106); context.lineTo(128, 42); context.lineTo(222, 108);
    context.moveTo(0, 66); context.lineTo(128, 31);
    context.moveTo(0, 44); context.lineTo(128, 25);
    for (const [x, top, end] of [[10, 44, 84], [43, 39, 71], [74, 35, 60], [101, 30, 49]]) {
      context.moveTo(x, top); context.lineTo(x, end);
    }
    context.moveTo(128, 18); context.lineTo(210, -6); context.lineTo(210, 69); context.lineTo(128, 40); context.closePath();
    context.stroke();
    context.fillStyle = '#ddb778';
    context.beginPath();
    context.moveTo(210, -4); context.lineTo(252, 9); context.lineTo(252, 82); context.lineTo(210, 68); context.closePath();
    context.fill();
    context.strokeStyle = '#836c4d';
    context.stroke();
    context.beginPath();
    context.moveTo(230, 3); context.lineTo(230, 75);
    context.moveTo(211, 31); context.lineTo(252, 45);
    context.stroke();
    context.restore();
  }

  function drawPortraitCard(canvas, windowArt, logo, book, slug, qr, recommendation) {
    const context = canvas.getContext('2d', {alpha: false});
    const width = 1055;
    const recommendationFont = '600 70px ' + serif;
    context.font = recommendationFont;
    const lines = portraitRecommendation(context, recommendation, width);
    const expansion = Math.min(185, (5 - lines.length) * 84);
    context.fillStyle = '#f7ecd7';
    context.fillRect(0, 0, 1200, 1500);
    context.strokeStyle = '#b4996f';
    context.lineWidth = 1.8;
    context.strokeRect(24, 24, 1152, 1452);
    drawPortraitWindow(context, windowArt, slug, expansion);
    context.textBaseline = 'top';
    paperText(context, book.title, 70, 466 + expansion, 1060, 105, 71, 700, '#232b2c');
    paperText(context, book.author + ' 著', 75, 598 + expansion, 1060, 58, 44, 600, '#674a2f');
    context.fillStyle = '#ab895e';
    context.fillRect(74, 686 + expansion, 171, 2);
    context.fillRect(66, 1249, 825, 2);
    context.fillStyle = '#252d2b';
    context.font = recommendationFont;
    const firstLine = 722 + expansion + (lines.length <= 2 ? 28 : 0);
    lines.forEach((line, index) => context.fillText(line, 74, firstLine + index * 100, width));
    drawBrand(context, logo, true);
    drawCorridorStamp(context);
    if (qr) drawQR(context, qr, true);
  }

  async function copyText(value, field, status, notice) {
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = notice;
    } catch (_) {
      field.value = value;
      field.hidden = false;
      field.focus();
      field.select();
      status.textContent = '請複製已選取的內容。';
    }
  }

  function enlargeCard(dialog, trigger, canvas) {
    const zoom = dialogNode('library-dialog library-card-zoom');
    if (canvas.height > canvas.width) zoom.classList.add('library-card-zoom-portrait');
    const header = node('header', 'library-dialog-header');
    const heading = node('h2', 'library-dialog-title', '放大書卡');
    heading.id = 'library-zoom-heading';
    zoom.setAttribute('aria-labelledby', heading.id);
    const close = button('關閉', 'library-button library-close');
    header.append(heading, close);
    const viewport = node('div', 'library-zoom-viewport');
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'region');
    viewport.setAttribute('aria-label', '書卡成圖，可用方向鍵捲動');
    const image = node('img', 'library-zoom-image');
    image.src = canvas.toDataURL('image/png');
    image.alt = canvas.getAttribute('aria-label');
    image.width = canvas.width;
    image.height = canvas.height;
    viewport.append(image);
    const scale = button('縮至視窗', 'library-button');
    const footer = node('div', 'library-zoom-footer');
    const hint = node('span', 'library-zoom-hint', '滑動查看全幅');
    scale.addEventListener('click', () => {
      const fitted = viewport.classList.toggle('library-zoom-fit');
      scale.textContent = fitted ? '放大成圖' : '縮至視窗';
      hint.hidden = fitted;
    });
    footer.append(scale, hint);
    zoom.append(header, viewport, footer);
    dialog.append(zoom);
    close.addEventListener('click', () => zoom.close());
    zoom.addEventListener('close', () => {
      zoom.remove();
      if (dialog.open) trigger.focus({preventScroll: true});
    }, {once: true});
    zoom.showModal();
    close.focus({preventScroll: true});
  }

  function openCard(trigger, slug, book) {
    const caption = '《' + book.title + '》　' + book.author + ' 著';
    const description = trigger.closest('.share-row') ? caption + '。分享連結通往整本書，不包含你的閱讀位置。' : caption;
    const session = openDialog(trigger, '分享書卡', description, 'library-card-dialog');
    const {dialog} = session;
    const canvas = node('canvas', 'library-card-preview');
    canvas.width = 1200;
    canvas.height = 1500;
    canvas.hidden = true;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '《' + book.title + '》分享書卡預覽');
    const art = node('div', 'library-card-art');
    const format = node('div', 'library-card-format');
    format.setAttribute('role', 'group');
    format.setAttribute('aria-label', '書卡版式');
    const portraitControl = button('直式 4:5', 'library-button');
    const landscapeControl = button('橫式', 'library-button');
    portraitControl.setAttribute('aria-pressed', 'true');
    landscapeControl.setAttribute('aria-pressed', 'false');
    format.append(portraitControl, landscapeControl);
    const placeholder = node('p', 'library-card-placeholder', '正在製作書卡…');
    art.append(placeholder, canvas);
    const enlargement = button('放大預覽', 'library-button library-enlarge');
    enlargement.setAttribute('aria-haspopup', 'dialog');
    enlargement.hidden = true;
    enlargement.addEventListener('click', () => enlargeCard(dialog, enlargement, canvas));
    const actions = node('div', 'library-card-primary');
    const options = node('details', 'library-card-options');
    const optionsActions = node('div', 'library-card-link-actions');
    options.append(node('summary', '', '作品連結選項'), optionsActions);
    const copy = button('複製作品連結', 'library-button');
    const copyRecommendation = button('複製推薦與連結', 'library-button');
    const download = link('下載書卡 PNG', 'library-button library-download', '');
    download.hidden = true;
    const shareLink = button('分享作品連結', 'library-button');
    shareLink.hidden = typeof navigator.share !== 'function';
    const shareImage = button('分享書卡', 'library-button library-share-image');
    shareImage.hidden = true;
    const recommendation = node('div', 'library-recommendation');
    const recommendationLabel = node('label', '', '你的推薦話語（選填）');
    recommendationLabel.htmlFor = 'library-recommendation-text';
    const editor = node('textarea', 'library-copy-field library-recommendation-text');
    editor.id = recommendationLabel.htmlFor;
    editor.rows = 2;
    editor.placeholder = '留空沿用作品介紹';
    const count = node('span', 'library-recommendation-count', '0 / ' + recommendationLimit);
    count.id = 'library-recommendation-count';
    const privacy = node('p', 'library-recommendation-privacy', '文字只在這次分享預覽中保留。');
    privacy.id = 'library-recommendation-privacy';
    editor.setAttribute('aria-describedby', privacy.id + ' ' + count.id);
    const clear = button('清空', 'library-button library-recommendation-clear');
    clear.disabled = true;
    const editorFooter = node('div', 'library-recommendation-footer');
    editorFooter.append(privacy, count, clear);
    recommendation.append(recommendationLabel, editor, editorFooter);
    const field = node('textarea', 'library-copy-field');
    field.readOnly = true;
    field.hidden = true;
    field.setAttribute('aria-label', '請複製分享內容');
    const status = node('p', 'library-card-status');
    status.setAttribute('role', 'status');
    const message = () => editor.value.trim() || book.blurb;
    const shareData = () => ({title: '《' + book.title + '》｜夜行紙頁',
      text: '推薦你讀《' + book.title + '》。' + message(), url: book.publicURL});
    copy.addEventListener('click', () => copyText(book.publicURL, field, status, '已複製公開作品連結。'));
    copyRecommendation.addEventListener('click', () =>
      copyText(shareData().text + '\n' + book.publicURL, field, status, '已複製推薦文字和作品連結。'));
    async function share(data) {
      try {
        await navigator.share(data);
      } catch (error) {
        if (error.name !== 'AbortError') status.textContent = '未能分享，可下載書卡或複製作品連結。';
      }
    }
    shareLink.addEventListener('click', () => share(shareData()));
    actions.append(copyRecommendation, shareImage, download);
    optionsActions.append(shareLink, copy);
    const layout = node('div', 'library-card-layout');
    const preview = node('div', 'library-card-stage');
    const edit = node('div', 'library-card-edit');
    preview.append(format, art, enlargement);
    edit.append(recommendation, actions, field, status, options);
    layout.append(preview, edit);
    dialog.append(layout);
    session.show();

    let backdrop;
    let logo;
    let qr;
    let ready = false;
    let generation = 0;
    let file;
    let portrait = true;
    function setFormat(next) {
      if (next === portrait) return;
      portrait = next;
      canvas.height = portrait ? 1500 : 630;
      layout.classList.toggle('library-card-landscape', !portrait);
      portraitControl.setAttribute('aria-pressed', String(portrait));
      landscapeControl.setAttribute('aria-pressed', String(!portrait));
      updateCard();
    }
    portraitControl.addEventListener('click', () => setFormat(true));
    landscapeControl.addEventListener('click', () => setFormat(false));
    function updateCard() {
      if (!ready || active !== session) return;
      const request = ++generation;
      download.removeAttribute('href');
      download.setAttribute('aria-disabled', 'true');
      shareImage.disabled = true;
      const text = message();
      const draw = portrait ? drawPortraitCard : drawLandscapeCard;
      draw(canvas, backdrop, logo, book, slug, qr, text);
      const mode = portrait ? '直式' : '橫式';
      canvas.setAttribute('aria-label', '《' + book.title + '》' + mode + '分享書卡，' + book.author + ' 著。' + text);
      canvas.hidden = false;
      placeholder.hidden = true;
      enlargement.hidden = false;
      canvas.toBlob(blob => {
        if (active !== session || !dialog.open || request !== generation) return;
        if (!blob) {
          status.textContent = '暫時未能下載書卡。仍可複製作品連結。';
          return;
        }
        if (session.url) URL.revokeObjectURL(session.url);
        session.url = URL.createObjectURL(blob);
        download.download = slug + '-nightpages-' + (portrait ? 'portrait' : 'landscape') + '.png';
        download.href = session.url;
        download.removeAttribute('aria-disabled');
        download.hidden = false;
        file = new File([blob], download.download, {type: 'image/png'});
        const canShare = typeof navigator.share === 'function' && navigator.canShare?.({...shareData(), files: [file]});
        shareImage.hidden = !canShare;
        shareImage.disabled = false;
        shareImage.classList.toggle('library-download', canShare);
        download.classList.toggle('library-download', !canShare);
      }, 'image/png');
    }
    function updateRecommendation() {
      const characters = graphemes(editor.value).slice(0, recommendationLimit);
      const value = characters.join('');
      if (value !== editor.value) editor.value = value;
      count.textContent = characters.length + ' / ' + recommendationLimit;
      clear.disabled = !value;
      field.hidden = true;
      status.textContent = '';
      updateCard();
    }
    editor.addEventListener('input', event => { if (!event.isComposing) updateRecommendation(); });
    editor.addEventListener('compositionend', updateRecommendation);
    clear.addEventListener('click', () => {
      editor.value = '';
      editor.focus();
      updateRecommendation();
    });
    shareImage.addEventListener('click', () => share({...shareData(), files: [file]}));

    const fontReady = document.fonts?.load('700 83px ' + serif, book.title + book.author + book.blurb).catch(() => {});
    const fallbackScene = single ? inlineImage('--window-art') : new URL('assets/window.webp', root).href;
    const scene = book.scene ? (single ? inlineImage(book.scene) : new URL('assets/vignettes/' + book.scene + '.webp', root).href) : fallbackScene;
    const windowArt = loadImage(scene).catch(() => scene !== fallbackScene ? loadImage(fallbackScene) : null).catch(() => null);
    Promise.all([windowArt, shareMasthead(), qrFor(book.publicURL), fontReady]).then(([loadedBackdrop, loadedLogo, loadedQr]) => {
      if (active !== session) return;
      backdrop = loadedBackdrop;
      logo = loadedLogo;
      qr = loadedQr;
      ready = true;
      updateCard();
    }).catch(() => {
      if (active !== session) return;
      placeholder.textContent = '暫時未能製作書卡。仍可複製作品連結。';
    });
  }

  function render() {
    if (active && !active.trigger.isConnected && active.dialog.open) active.dialog.close();
    const entry = main.querySelector('[data-library-entry]') || main.querySelector('.home-catalog .section-head');
    if (entry && books.size && !entry.querySelector('.library-entry')) {
      const control = button('我的書單', 'library-button library-entry');
      const news = node('span', 'library-news');
      news.dataset.libraryNews = '';
      news.hidden = true;
      control.setAttribute('aria-haspopup', 'dialog');
      control.addEventListener('click', () => openShelf(control));
      entry.append(control, news, storageNotice());
    }
    main.querySelectorAll('.catalog-item[data-book]:not([data-library-private])').forEach(book => {
      const actions = book.querySelector('.action-row');
      const bookmark = book.querySelector('[data-catalog-wanted]') || actions;
      if (bookmark) addWanted(bookmark, book.dataset.book);
      const more = book.querySelector('.catalog-options__items') || actions;
      if (more) addFollow(more, book.dataset.book);
      if (actions) addShare(actions, book.dataset.book, true);
    });
    const bookActions = main.querySelector('.book-reading-action');
    const primary = bookActions?.querySelector('[data-book]');
    if (primary && books.has(primary.dataset.book) && !bookActions.querySelector('.library-book-tools')) {
      const tools = node('div', 'library-book-tools');
      addWanted(tools, primary.dataset.book);
      addFollow(tools, primary.dataset.book, true);
      addShare(tools, primary.dataset.book);
      bookActions.append(tools, storageNotice());
    }
    const article = main.querySelector('.reader-article[data-book]');
    const shareRow = main.querySelector('.share-row');
    if (article && shareRow) addShare(shareRow, article.dataset.book);
    const latest = main.querySelector('.reader-latest');
    const latestBook = article && books.get(article.dataset.book);
    if (latest && latestBook?.serial) {
      if (!latestBook.chapters && latest.dataset.followChapters) {
        latestBook.chapters = JSON.parse(latest.dataset.followChapters);
      }
      let entry = latest.nextElementSibling;
      if (!entry?.classList.contains('library-reader-follow')) {
        entry = node('div', 'library-reader-follow');
        latest.after(entry);
      }
      addFollow(entry, article.dataset.book);
      addRss(entry, latestBook);
    }
    const offline = main.querySelector('[data-library-privacy], .offline-controls');
    const privacyAnchor = offline || main.querySelector('.reading-state-actions') || main.querySelector('.reading-state') || bookActions;
    const slug = primary?.dataset.book || article?.dataset.book || offline?.dataset.offlineBook;
    const title = books.get(slug)?.title || main.querySelector('.hero-title')?.textContent
      || main.querySelector('.reader-book-label')?.textContent.match(/《(.+?)》/)?.[1] || '這本作品';
    if (privacyAnchor) addPrivacy(privacyAnchor, slug, title);
    refreshReading();
  }

  function init() {
    render();
    new MutationObserver(render).observe(main, {childList: true});
  }

  addEventListener('storage', event => {
    if (event.key === null || event.key === wantedKey || event.key === followedKey || event.key.startsWith(progressPrefix)) {
      refreshReading();
      if (active?.refresh) active.refresh();
    }
  });
  addEventListener('pageshow', refreshReading);
  document.addEventListener('click', confirmAgePrivacy, true);
  window.NightPagesLibrary = {refreshHome: () => refreshHome(), refreshReading, readingNext, handlesBook: slug => Boolean(books.get(slug)?.chapters)};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
