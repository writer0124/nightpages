/* Release-only, private aggregate statistics. No reader state or URL parameters. */
(function countPage(chapterTitle) {
  'use strict';
  try {
    if (window.__nightPagesCounted && !chapterTitle) return;
    var endpoint = __GOATCOUNTER_ENDPOINT__;
    var base = '/nightpages/';
    if (!endpoint || location.origin !== 'https://writer0124.github.io' ||
        location.pathname.indexOf(base) !== 0 || window.top !== window.self ||
        document.prerendering || navigator.webdriver || !document.getElementById('paper-page') ||
        document.getElementById('preview-pages')) return;

    // This permanent footer survives age-gate and reading-setting re-renders.
    var footer = document.getElementById('footer-inner');
    if (footer && !document.getElementById('analytics-notice')) {
      var notice = document.createElement('div');
      notice.id = 'analytics-notice';
      notice.appendChild(document.createTextNode('本站使用 GoatCounter 統計造訪；不傳送書籤、已讀標記或閱讀位置。'));
      footer.appendChild(notice);
    }
    // Chapters opened within this document use the same public page labels.
    window.NightPagesCountChapter = countPage;
    // Offline visits are never queued for later transmission.
    if (navigator.onLine === false || typeof window.fetch !== 'function') return;
    var path = location.pathname.replace(/\/index\.html$/, '/');
    var request = new URL(endpoint);
    request.searchParams.set('p', path);
    // Capture the server-rendered label before app.js unlocks a restricted page.
    request.searchParams.set('t', chapterTitle || document.title);
    if (!chapterTitle && document.referrer) {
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
