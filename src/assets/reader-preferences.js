/* Shared early and runtime reading preferences. No network or external fonts. */
(function () {
  'use strict';
  if (window.NightPagesPrefs) return;
  document.documentElement.setAttribute('data-folio-lazy-art', '');
  var KEY = 'night_pages_preferences_v1';
  var LEGACY_THEME = 'paper_shelf_theme_v1', LEGACY_FONT = 'paper_shelf_font_v1';
  var DEFAULTS = {size:18, face:'serif', leading:1.98, spacing:'standard', theme:'system'};
  var subscribers = [], persistent = true, media = null, appliedTheme = null;
  try { if (window.matchMedia) media = window.matchMedia('(prefers-color-scheme: dark)'); } catch (_) {}
  function defaults() { return Object.assign({},DEFAULTS); }
  function valid(input, base) {
    var result = base || defaults();
    if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
    if ([18,21,24,28].indexOf(input.size) >= 0) result.size = input.size;
    if (['serif','sans'].indexOf(input.face) >= 0) result.face = input.face;
    if ([1.7,1.98,2.2].indexOf(input.leading) >= 0) result.leading = input.leading;
    if (['compact','standard','wide'].indexOf(input.spacing) >= 0) result.spacing = input.spacing;
    if (['system','light','dark'].indexOf(input.theme) >= 0) result.theme = input.theme;
    return result;
  }
  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw !== null) {
        try { return valid(JSON.parse(raw)); } catch (_) { return defaults(); }
      }
      var oldTheme = localStorage.getItem(LEGACY_THEME), oldFont = localStorage.getItem(LEGACY_FONT);
      return valid({theme:oldTheme, size:{normal:18, large:21, xlarge:24}[oldFont]});
    } catch (_) { persistent = false; return defaults(); }
  }
  var current = read();
  function snapshot(value) {
    value = value || current;
    return {size:value.size, face:value.face, leading:value.leading, spacing:value.spacing, theme:value.theme,
      effectiveTheme:value.theme === 'system' ? (media && media.matches ? 'dark' : 'light') : value.theme,
      persistent:persistent};
  }
  function notify(event) {
    subscribers.slice().forEach(function (callback) { try { callback(event); } catch (_) {} });
  }
  function apply() {
    var html = document.documentElement, state = snapshot();
    html.setAttribute('data-theme', state.effectiveTheme);
    html.setAttribute('data-theme-preference', state.theme);
    html.setAttribute('data-reader-size', String(state.size));
    html.setAttribute('data-reader-face', state.face);
    html.setAttribute('data-reader-leading', String(state.leading));
    html.setAttribute('data-reader-spacing', state.spacing);
    html.setAttribute('data-font-size', {18:'normal',21:'large',24:'xlarge',28:'xxlarge'}[state.size]);
    html.style.setProperty('--reader-size', state.size + 'px');
    html.style.setProperty('--reader-leading', String(state.leading));
    appliedTheme = state.effectiveTheme;
  }
  function changed(a,b) { return ['size','face','leading','spacing','theme','effectiveTheme','persistent'].some(function (key) { return a[key] !== b[key]; }); }
  function transition(next, source, previous) {
    previous = previous || snapshot();
    var nextState = snapshot(next);
    if (!changed(previous,nextState)) { current = next; apply(); return snapshot(); }
    notify({phase:'before', previous:previous, current:nextState, source:source});
    current = next;
    apply();
    notify({phase:'after', previous:previous, current:snapshot(), source:source});
    return snapshot();
  }
  function write(next) {
    if (!persistent) return;
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch (_) { persistent = false; }
  }
  function set(partial) {
    var previous = snapshot(), next = valid(partial, valid(current));
    write(next);
    return transition(next,'set',previous);
  }
  function reset() {
    var previous = snapshot(), next = defaults();
    // An explicit current record prevents legacy values reappearing after reset.
    write(next);
    return transition(next,'reset',previous);
  }
  function onSystem() {
    if (current.theme !== 'system') return;
    var previous = snapshot();
    previous.effectiveTheme = appliedTheme || previous.effectiveTheme;
    transition(valid(current),'system',previous);
  }
  if (media) {
    if (media.addEventListener) media.addEventListener('change',onSystem);
    else if (media.addListener) media.addListener(onSystem);
  }
  window.addEventListener('storage',function (event) {
    if (event.key !== KEY && event.key !== LEGACY_THEME && event.key !== LEGACY_FONT && event.key !== null) return;
    // A storage event from another tab is useful only while storage can be read.
    if (!persistent) return;
    var previous = snapshot(), next = read();
    transition(next,'storage',previous);
  });
  window.NightPagesPrefs = {
    get:function () { return snapshot(); },
    set:set,
    reset:reset,
    subscribe:function (callback) {
      if (typeof callback !== 'function') return function () {};
      subscribers.push(callback);
      return function () { var index = subscribers.indexOf(callback); if (index >= 0) subscribers.splice(index,1); };
    }
  };
  apply();
})();
