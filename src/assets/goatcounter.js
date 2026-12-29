/* Release-only, private aggregate statistics. No reader state or URL parameters. */
(function countPage(chapter) {
  'use strict';
  try {
    if (window.__nightPagesCounted && !chapter) return;
    var config = __GOATCOUNTER_CONFIG__;
    var record = document.getElementById('paper-page');
    if (!config.endpoint || location.origin !== config.origin ||
        !location.pathname.startsWith(config.basePath) || window.top !== window.self ||
        document.prerendering || navigator.webdriver || !record ||
        document.getElementById('preview-pages')) return;
    var page = chapter || JSON.parse(record.textContent);
    window.NightPagesCountChapter = countPage;
    if (page.analyticsRestricted !== false) return;

    var privacySignal = navigator.globalPrivacyControl === true;
    var key = 'night_pages_statistics_enabled_v1';
    var legacyOptOutKey = 'night_pages_statistics_opt_out';
    var pendingKey = 'night_pages_statistics_withdrawal_pending_v1';
    function saveWithdrawal() {
      try {
        window.localStorage.setItem(key, '0');
        return window.localStorage.getItem(key) === '0';
      } catch (_) { return false; }
    }
    function saveEnable() {
      try {
        window.localStorage.setItem(key, '1');
        if (window.localStorage.getItem(key) !== '1') return false;
        if (window.localStorage.getItem(legacyOptOutKey) === '1') {
          window.localStorage.removeItem(legacyOptOutKey);
          return window.localStorage.getItem(legacyOptOutKey) !== '1';
        }
        return true;
      } catch (_) { return false; }
    }
    function tabWithdrawalPending() {
      try { return window.sessionStorage.getItem(pendingKey) === '1'; }
      catch (_) { return false; }
    }
    function clearTabWithdrawal() {
      try { window.sessionStorage.removeItem(pendingKey); } catch (_) {}
    }
    var enabled = false;
    var storageAvailable = true;
    if (!privacySignal) {
      try {
        var preference = window.localStorage.getItem(key);
        enabled = (preference === null || preference === '1') &&
          window.localStorage.getItem(legacyOptOutKey) !== '1';
      } catch (_) { storageAvailable = false; }
    }
    var tabProtected = !privacySignal && tabWithdrawalPending();
    var withdrawalPending = tabProtected && (enabled || !storageAvailable);
    if (tabProtected || window.NightPagesStatisticsDisabled) enabled = false;

    // This permanent footer survives age-gate and reading-setting re-renders.
    var footer = document.getElementById('footer-inner');
    if (footer && !document.getElementById('analytics-notice')) {
      var notice = document.createElement('div');
      notice.id = 'analytics-notice';
      var detail = document.createElement('p');
      detail.textContent = '公開頁預設會將本頁路徑、標題及外站來源網域傳送給 GoatCounter 作造訪統計。可隨時在這裏停用。';
      var toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'text-action';
      var state = document.createElement('span');
      state.setAttribute('role', 'status');
      function showPreference(justEnabled) {
        toggle.textContent = withdrawalPending ? '重試撤回造訪統計' : enabled ? '停用造訪統計' : '啟用造訪統計';
        toggle.hidden = privacySignal || (!storageAvailable && !withdrawalPending);
        if (privacySignal) state.textContent = '已遵循瀏覽器的全球私隱控制。';
        else if (withdrawalPending) {
          state.textContent = '無法永久儲存撤回。已送出的統計請求無法收回。' + (tabProtected
            ? '此分頁後續造訪暫停統計，其他分頁仍可能統計。'
            : '本頁後續不統計，重新載入或開啟下一頁後可能恢復統計。');
        } else {
          state.textContent = !storageAvailable ? '此瀏覽器無法儲存選擇，本頁不統計。' : !enabled ? '目前不統計。'
            : justEnabled ? '已啟用，從下次造訪開始統計。' : '已啟用造訪統計。';
        }
      }
      toggle.addEventListener('click', function () {
        if (privacySignal) return;
        if (enabled || withdrawalPending) {
          enabled = false;
          withdrawalPending = !saveWithdrawal();
          if (withdrawalPending) {
            try { window.sessionStorage.setItem(pendingKey, '1'); } catch (_) {}
            tabProtected = tabWithdrawalPending();
          } else {
            storageAvailable = true;
            if (tabProtected) clearTabWithdrawal();
          }
        } else {
          if (tabWithdrawalPending()) clearTabWithdrawal();
          enabled = !tabWithdrawalPending() && saveEnable();
          storageAvailable = enabled;
        }
        window.NightPagesStatisticsDisabled = !enabled;
        showPreference(enabled);
      });
      showPreference();
      notice.appendChild(detail);
      notice.appendChild(toggle);
      notice.appendChild(state);
      footer.appendChild(notice);
    }
    // Offline visits are never queued for later transmission.
    if (!enabled || navigator.onLine === false || typeof window.fetch !== 'function') return;
    var path = location.pathname.replace(/\/index\.html$/, '/');
    var request = new URL(config.endpoint);
    request.searchParams.set('p', path);
    request.searchParams.set('t', chapter ? page.default.title : document.title);
    if (!chapter && document.referrer) {
      try {
        var source = new URL(document.referrer);
        if (/^https?:$/.test(source.protocol) && source.origin !== location.origin)
          request.searchParams.set('r', source.origin);
      } catch (_) {}
    }
    request.searchParams.set('rnd', String(Math.random()));
    window.__nightPagesCounted = true;
    // The official /count GET API accepts these stable fields. In particular,
    // do not use count.js, which also sends location.search as campaign data.
    var result = window.fetch(request.href, {
      method: 'GET', mode: 'no-cors', credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', keepalive: true
    });
    if (result && typeof result.catch === 'function') result.catch(function () {});
  } catch (_) {
    // A blocked or unavailable statistics service must never affect reading.
  }
})();
