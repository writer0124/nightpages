/* Reading-page tools share the same bookmark across both site builds. */
(function () {
  'use strict';

  var body, rail, percent, topButton, bar, header, observer, artObserver, returnButton, readingStart;
  var continuationViews = new WeakSet();

  function update() {
    if (!bar) return;
    if (!body) {
      bar.style.width = '0%';
      return;
    }
    var sample = window.NightPagesProgress?.readingMetrics?.();
    if (!sample) {
      var rect = body.getBoundingClientRect();
      var edge = Math.max(0, header ? header.getBoundingClientRect().bottom : 0);
      var distance = Math.max(1, rect.height - (innerHeight - edge));
      sample = {
        percent: Math.round(Math.min(1, Math.max(0, (edge - rect.top) / distance)) * 100),
        showRail: rect.top <= edge && rect.bottom >= innerHeight * .72
      };
    }
    var value = sample.percent;
    bar.style.width = value + '%';
    if (!rail) return;
    rail.hidden = !sample.showRail;
    if (percent.textContent === value + '%') return;
    percent.textContent = value + '%';
    topButton.setAttribute('aria-label', '本章進度 ' + value + '%，回到章首');
  }

  function showBookmark() {
    var progress = window.NightPagesProgress;
    if (returnButton) returnButton.hidden = !(progress && progress.hasBookmark && progress.hasBookmark());
  }

  function watchEndArt() {
    if (artObserver) artObserver.disconnect();
    var art = document.querySelector('.reader-colophon .folio-vignette');
    if (!art || art.hasAttribute('data-folio-visible')) return;
    if (!window.IntersectionObserver) {
      art.setAttribute('data-folio-visible', '');
      return;
    }
    artObserver = new IntersectionObserver(function (entries, watching) {
      if (!entries[0]?.isIntersecting) return;
      art.setAttribute('data-folio-visible', '');
      watching.disconnect();
    }, {rootMargin:'350px 0px'});
    artObserver.observe(art);
  }

  function placeContinuation() {
    var article = body?.closest('[data-folio-after-prologue]');
    var navigation = window.NightPagesNavigation?.intent();
    if (!article || !navigation || navigation.start || navigation.resume || navigation.section ||
        continuationViews.has(article)) return;
    var url = new URL(navigation.single ? location.hash.slice(1) : location.href, location.href);
    if (url.searchParams.get('after-prologue') !== '1') return;
    var progress = window.NightPagesProgress;
    if (history.state?.nightPagesReading?.chapter === article.dataset.chapter && progress?.hasBookmark()) return;
    var target = body.children[Number(article.dataset.folioAfterPrologue)], href = location.href;
    while (target) {
      var text = target.textContent.trim();
      if (text && !/^(?:[-‐‑‒–—―_*＊·•]\s*){2,}$/.test(text)) break;
      target = target.nextElementSibling;
    }
    if (!target) return;
    continuationViews.add(article);
    requestAnimationFrame(function () {
      if (!target.isConnected || location.href !== href) return;
      // Match the regular reading reference underneath the sticky header.
      var y = scrollY + target.getBoundingClientRect().top - Math.max(0, header?.getBoundingClientRect().bottom || 0) - 16;
      if (progress) progress.restoreLive({plain:true, y:y});
      else window.scrollTo({top:y, behavior:'instant'});
      if (!target.hasAttribute('tabindex')) {
        target.tabIndex = -1;
        target.addEventListener('blur', function () { target.removeAttribute('tabindex'); }, {once:true});
      }
      target.focus({preventScroll:true});
    });
  }

  function refresh() {
    if (observer) observer.disconnect();
    body = document.querySelector('.reader-body');
    readingStart = null;
    bar = document.getElementById('reading-progress');
    header = document.querySelector('.site-header');
    var actions = header && header.querySelector('.header-actions');
    var freshRail = document.querySelector('#main-inner .folio-rail');
    if (rail && (freshRail || !body)) rail.remove();
    rail = body && (freshRail || rail);
    if (freshRail && actions) actions.prepend(freshRail);
    percent = rail && rail.querySelector('.folio-percent');
    topButton = rail && rail.querySelector('[data-folio-top]');
    returnButton = document.querySelector('[data-folio-return]');
    showBookmark();
    watchEndArt();
    update();
    placeContinuation();
    if (body && window.ResizeObserver) {
      observer = new ResizeObserver(update);
      observer.observe(body);
    }
  }

  function dismissLocationOutside(event) {
    var disclosure = header && header.querySelector('.reader-location[open]');
    if (disclosure && !disclosure.contains(event.target)) disclosure.open = false;
  }
  document.addEventListener('focusin', dismissLocationOutside);
  ['focusin', 'pointerdown', 'wheel', 'touchstart'].forEach(function (type) {
    document.addEventListener(type, function () { readingStart = null; }, {passive:true});
  });

  document.addEventListener('click', function (event) {
    dismissLocationOutside(event);
    var volume = event.target.closest('[data-folio-volume]');
    if (volume && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      var heading = document.getElementById(volume.dataset.folioVolume);
      if (heading) {
        event.preventDefault();
        heading.focus({preventScroll:true});
        heading.scrollIntoView({block:'start', behavior:'instant'});
      }
      return;
    }
    var progress = window.NightPagesProgress;
    if (!body || !progress) return;
    if (event.target.closest('[data-folio-top]')) {
      progress.prepareNavigation();
      showBookmark();
      var title = document.querySelector('.reader-chapter-title');
      if (title) {
        title.setAttribute('tabindex','-1');
        title.focus({preventScroll:true});
      }
      progress.restoreLive({plain:true, y:0});
    } else if (event.target.closest('[data-folio-return]') && progress.restoreBookmark) {
      progress.restoreBookmark();
    }
  });

  function canFollowReading(event) {
    var target = event.target;
    return body && event.isTrusted && !event.defaultPrevented && !event.isComposing &&
      !event.ctrlKey && !event.altKey && !event.metaKey && getSelection()?.isCollapsed !== false &&
      (target === document.body || target.matches('#site-content, .reader-chapter-title, .reader-body :is(p, h2, h3)[tabindex="-1"]')) &&
      !document.querySelector('dialog[open], .reader-location[open], .reading-preferences:not([hidden])');
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Tab') return;
    var start = readingStart;
    readingStart = null;
    var space = event.key === ' ' || event.key === 'Spacebar';
    if ((!space && (event.shiftKey || !/^(?:PageDown|PageUp|ArrowDown|ArrowUp|End)$/.test(event.key))) ||
        !canFollowReading(event)) return;
    readingStart = {
      target:event.target,
      y:start?.target === event.target ? start.y : scrollY,
      end:event.key === 'End' ? event : null
    };
  }, true);

  function focusTabStart(anchor, temporary) {
    if (!anchor.hasAttribute('tabindex')) {
      anchor.tabIndex = -1;
      anchor.addEventListener('blur', function () { anchor.removeAttribute('tabindex'); }, {once:true});
    }
    anchor.focus({preventScroll:true});
    if (temporary) requestAnimationFrame(function () { anchor.remove(); });
  }

  function followReadingWithTab(target, fromEnd) {
    var top = Math.max(0, header?.getBoundingClientRect().bottom || 0, window.visualViewport?.offsetTop || 0);
    var precedingControl = null;
    var controls = document.querySelectorAll(':is(#site-content, .site-footer) :is(a[href], button, input, select, textarea, summary, [tabindex])');
    for (var control of controls) {
      if (control.tabIndex < 0 || control.matches(':disabled') || control.closest('[hidden], [inert]') ||
          !(target.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING) ||
          !control.getClientRects().length || getComputedStyle(control).visibility !== 'visible') continue;
      if (control.getBoundingClientRect().bottom <= top) {
        precedingControl = control;
        continue;
      }
      if (precedingControl && (!fromEnd || control.closest('.reader-colophon, .site-footer'))) {
        var anchor = control.parentElement;
        if (!anchor.contains(precedingControl) && anchor.tabIndex < 0) {
          focusTabStart(anchor);
        } else {
          // Continue from between controls when they share a container that has already scrolled past.
          var point = document.createElement('span');
          point.style.position = 'absolute';
          control.before(point);
          focusTabStart(point, true);
        }
        return;
      }
      break;
    }
    if (fromEnd) {
      var end = document.querySelector('.reader-colophon');
      if (end) focusTabStart(end);
    }
  }

  document.addEventListener('keydown', function(event) {
    if (body && event.key === 'Tab' && event.isTrusted && !event.defaultPrevented &&
        !event.ctrlKey && !event.altKey && !event.metaKey) {
      var start = readingStart;
      readingStart = null;
      var root = document.documentElement;
      root.classList.add('folio-tabbing');
      requestAnimationFrame(function () { root.classList.remove('folio-tabbing'); });
      if (!event.shiftKey && start?.target === event.target && canFollowReading(event)) {
        var fromEnd = start.end && !start.end.defaultPrevented;
        if (fromEnd || Math.abs(scrollY-start.y)>1) followReadingWithTab(event.target, fromEnd);
      }
    }
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    var disclosure = header && header.querySelector('.reader-location[open]');
    if (!disclosure?.offsetWidth) return;
    event.preventDefault();
    disclosure.open = false;
    disclosure.querySelector('summary').focus({preventScroll:true});
  });

  window.NightPagesFolio = {refresh:refresh, update:update};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
  else refresh();
})();
