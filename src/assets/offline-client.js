/* Opt-in whole-book offline storage, scoped to this static deployment. */
(function () {
  'use strict';

  var script = document.currentScript;
  var base = script && script.src ? new URL('../', script.src) : null;
  var service = navigator.serviceWorker;
  var initialBookPage = service && !service.controller ? location.pathname : null;
  var registration;
  var registering;
  var setupFailed = false;
  var working = new Set();
  var statusCalls = new WeakMap();
  var clearNotes = new WeakMap();
  var errors = new Map();
  var completeMessage = '已儲存整本，可離線閱讀。';
  var unavailable = '暫時未能啟用離線功能。連線後可再按「儲存整本」重試。';

  function panels() { return Array.from(document.querySelectorAll('.offline-controls')); }

  function text(panel, message) {
    var label = panel.querySelector('.offline-status');
    if (label) label.textContent = message;
  }

  function showError(panel) {
    var label = panel.querySelector('.offline-error');
    if (!label) return;
    var message = errors.get(panel.dataset.offlineBook) || '';
    if (label.textContent !== message) label.textContent = message;
    label.hidden = !message;
  }

  function activeWorker() { return service.controller || registration && registration.active; }

  function waitForActivation(value) {
    return new Promise(function (resolve, reject) {
      var installer;
      var deadline = setTimeout(function () { settle(); }, 8000);
      function settle(worker) {
        clearTimeout(deadline);
        if (installer) installer.removeEventListener('statechange', check);
        service.removeEventListener('controllerchange', check);
        value.removeEventListener('updatefound', check);
        if (worker) resolve(worker);
        else reject(Error(unavailable));
      }
      function check() {
        var current = activeWorker();
        if (current) { settle(current); return; }
        if (installer && installer.state === 'redundant') { settle(); return; }
        if (value.installing && value.installing !== installer) {
          if (installer) installer.removeEventListener('statechange', check);
          installer = value.installing;
          installer.addEventListener('statechange', check);
        }
      }
      service.addEventListener('controllerchange', check);
      value.addEventListener('updatefound', check);
      check();
    });
  }

  function prepare() {
    var current = activeWorker();
    if (current) return Promise.resolve(current);
    if (!registering) {
      setupFailed = false;
      var timer;
      var deadline = new Promise(function (_, reject) {
        timer = setTimeout(function () { reject(Error(unavailable)); }, 8000);
      });
      var start = service.register(new URL('sw.js', base).href, {scope: base.pathname});
      registering = Promise.race([start, deadline]).then(function (value) {
        clearTimeout(timer);
        if (!value) throw Error(unavailable);
        registration = value;
        return waitForActivation(value);
      }).catch(function () {
        setupFailed = true;
        throw Error(unavailable);
      }).finally(function () {
        clearTimeout(timer);
        registering = null;
      });
    }
    return registering;
  }

  function request(type, book, onProgress) {
    return new Promise(function (resolve, reject) {
      var worker = activeWorker();
      if (!worker) {
        reject(Error(unavailable));
        return;
      }
      var channel = new MessageChannel();
      var timeout;
      function armTimeout() {
        clearTimeout(timeout);
        timeout = setTimeout(function () {
          channel.port1.close();
          reject(Error('儲存未完成，請稍後重試。'));
        }, type === 'DOWNLOAD_BOOK' || type === 'DELETE_BOOK' ? 120000 : 6000);
      }
      channel.port1.onmessage = function (event) {
        var data = event.data;
        if (data.type === 'progress') {
          armTimeout();
          if (onProgress) onProgress(data);
          return;
        }
        clearTimeout(timeout);
        channel.port1.close();
        if (data.error) reject(Error(data.error));
        else resolve(data);
      };
      armTimeout();
      worker.postMessage({type: type, book: book}, [channel.port2]);
    });
  }

  function statusLabel(data) {
    if (data.complete) return completeMessage;
    if (data.count > 0 && data.count === data.total) return '書頁已齊備，可再按一次補齊離線資源。';
    if (data.count > 0) return '已儲存部分內容（' + data.count + '/' + data.total + ' 頁），可繼續下載。';
    return '尚未儲存整本供離線閱讀。';
  }

  function refresh(onlyBook, verify) {
    var supported = base && service;
    var active = supported && activeWorker();
    if (active && initialBookPage === location.pathname && document.querySelector('.reader-body, .offline-controls')) {
      // A first direct visit loads before the worker can see the navigation.
      initialBookPage = null;
      request('CACHE_OPEN_BOOK_PAGE').catch(function () {});
    }
    panels().forEach(function (panel) {
      var book = panel.dataset.offlineBook;
      if (onlyBook && onlyBook !== book) return;
      showError(panel);
      var save = panel.querySelector('[data-action="offline-save"]');
      var clear = panel.querySelector('[data-action="offline-clear"]');
      if (save) save.hidden = !supported;
      if (clear) clear.hidden = !active;
      if (!supported) {
        text(panel, '此瀏覽器未支援整本離線儲存。作品仍可連線閱讀。');
        return;
      }
      if (working.has(book)) return;
      var label = panel.querySelector('.offline-status');
      if (verify && label && label.textContent === completeMessage) text(panel, '正在確認離線副本。');
      if (!active) {
        if (setupFailed) text(panel, unavailable);
        return;
      }
      var statusCall = request('STATUS', book);
      statusCalls.set(panel, statusCall);
      function isCurrent() {
        return statusCalls.get(panel) === statusCall && panel.isConnected && activeWorker() === active;
      }
      statusCall.then(function (data) {
        if (!isCurrent()) return;
        if (data.count) clearNotes.delete(panel);
        text(panel, clearNotes.get(panel) || statusLabel(data));
      }, function () {
        if (isCurrent()) text(panel, '暫時未能確認離線副本，可稍後重試。');
      });
    });
  }

  function verifyStatus() { refresh(null, true); }
  function setup() { prepare().then(verifyStatus, verifyStatus); }

  function confirmRemoval(button) {
    var dialog = document.createElement('dialog');
    var description = '這個瀏覽器儲存的本書書頁及專屬資源會被清除。閱讀進度、書單和其他作品會保留。';
    if (typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm('清除本書離線副本？\n' + description));
    dialog.className = 'offline-confirm';
    dialog.setAttribute('aria-labelledby', 'offline-confirm-title');
    dialog.setAttribute('aria-describedby', 'offline-confirm-description');
    dialog.innerHTML = '<h2 id="offline-confirm-title">清除本書離線副本？</h2><p id="offline-confirm-description">' + description + '</p>'
      + '<form method="dialog"><button class="btn btn--quiet" value="cancel" autofocus>取消</button>'
      + '<button class="btn btn--primary" value="clear">清除離線副本</button></form>';
    return new Promise(function (resolve) {
      dialog.addEventListener('close', function () {
        var confirmed = dialog.returnValue === 'clear';
        dialog.remove();
        if (button.isConnected) button.focus({preventScroll: true});
        resolve(confirmed);
      }, {once: true});
      document.body.append(dialog);
      dialog.showModal();
    });
  }

  async function runAction(button, panel, clear) {
    var book = panel.dataset.offlineBook;
    if (working.has(book)) return;
    if (clear && !await confirmRemoval(button)) return;
    if (!panel.isConnected || working.has(book)) return;
    statusCalls.delete(panel);
    clearNotes.delete(panel);
    errors.delete(book);
    showError(panel);
    working.add(book);
    var buttons = panel.querySelectorAll('[data-action="offline-save"], [data-action="offline-clear"]');
    buttons.forEach(function (control) { control.disabled = true; });
    text(panel, clear ? '正在清除本書離線副本。' : activeWorker() ? '正在儲存，請保持此頁開啟。' : '正在啟用離線功能。');
    try {
      await prepare();
      if (clear) {
        var result = await request('DELETE_BOOK', book);
        var clearNote = result.removed ? '本書的離線副本已清除。' : '本書沒有可清除的離線副本。';
        clearNotes.set(panel, clearNote);
        text(panel, clearNote);
      } else {
        text(panel, '正在儲存，請保持此頁開啟。');
        var data = await request('DOWNLOAD_BOOK', book, function (progress) {
          text(panel, '正在儲存作品…' + progress.count + '/' + progress.total + ' 頁');
        });
        if (!data.complete) throw Error('部分資源未儲存成功。');
      }
    } catch (error) {
      errors.set(book, navigator.onLine === false && !clear ? '目前沒有網絡連線。重新連線後可再按「離線儲存」，接續已儲存的部分。'
        : error.message + (clear || error.message === unavailable ? '' : ' 可再按一次繼續。'));
      showError(panel);
    } finally {
      buttons.forEach(function (control) { control.disabled = false; });
      var removeButton = panel.querySelector('[data-action="offline-clear"]');
      if (removeButton) removeButton.hidden = !activeWorker();
      working.delete(book);
      if (clear && button.isConnected) button.focus({preventScroll: true});
      refresh(book);
    }
  }

  async function bookOperation(type, book) {
    if (!base || !service) return Promise.reject(Error(unavailable));
    if (!activeWorker()) {
      var current = registration || await service.getRegistration(base.href);
      if (!current) return type === 'STATUS' ? {complete: false, count: 0, total: 0} : {removed: false};
      registration = current;
      await waitForActivation(current);
    }
    return request(type, book);
  }
  window.NightPagesOffline = {
    refresh: function () { refresh(); },
    status: function (book) { return bookOperation('STATUS', book); },
    clearBook: function (book) {
      return bookOperation('DELETE_BOOK', book).then(function (result) {
        refresh(book);
        return result;
      });
    }
  };
  if (!base || !service) { refresh(); return; }
  setup();
  service.addEventListener('controllerchange', verifyStatus);
  service.addEventListener('message', function (event) {
    if (event.source === activeWorker() && event.data && event.data.type === 'OFFLINE_STATUS_CHANGED') {
      refresh(event.data.book, true);
    }
  });
  window.addEventListener('online', function () { if (activeWorker()) verifyStatus(); else setup(); });
  window.addEventListener('offline', verifyStatus);
  window.addEventListener('focus', verifyStatus);
  window.addEventListener('pageshow', verifyStatus);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) verifyStatus(); });

  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-action="offline-save"], [data-action="offline-clear"]');
    var panel = button && button.closest('.offline-controls');
    if (panel) runAction(button, panel, button.dataset.action === 'offline-clear');
  });
})();
