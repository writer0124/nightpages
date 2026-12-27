/* 夜行紙頁：由讀者啟動的本機中文朗讀。 */
(function (root) {
  'use strict';
  var active = null;
  var RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 3];
  var RATE_KEY = 'night_pages_speech_rate_v1';
  var unsavedRate = null;

  function loadRate() {
    if (unsavedRate !== null) return unsavedRate;
    try { return root.localStorage.getItem(RATE_KEY); }
    catch (_) { return null; }
  }
  function saveRate(value) {
    try { root.localStorage.setItem(RATE_KEY, String(value)); unsavedRate = null; }
    catch (_) { unsavedRate = value; }
  }

  function chinese(voice) {
    return voice && voice.localService === true && /^(zh|yue)([-_]|$)/i.test(voice.lang || '');
  }
  function rank(voice) {
    var lang = (voice.lang || '').replace(/_/g, '-').toLowerCase();
    if (/^(zh|yue)-hk(?:-|$)/.test(lang)) return 0;
    if (/^zh-(tw|hant)(?:-|$)/.test(lang)) return 1;
    return 2;
  }
  function chunksFrom(body) {
    var blocks = Array.prototype.slice.call(body.querySelectorAll('p, h2, h3, h4, li, blockquote'));
    var chunks = [], paragraphs = [];
    blocks.forEach(function (block) {
      if (block.closest && block.closest('[hidden], [aria-hidden="true"], nav, button, select, [data-speech]')) return;
      if ((block.tagName === 'BLOCKQUOTE' || block.tagName === 'LI') && block.querySelector('p, li')) return;
      var text = (typeof block.innerText === 'string' ? block.innerText : block.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) return;
      var paragraph = {block: block, text: text, start: chunks.length, number: paragraphs.length + 1};
      paragraphs.push(paragraph);
      var part = [], count = 0;
      Array.from(text).forEach(function (character) {
        part.push(character); count += 1;
        if (count >= 140 || (count >= 36 && /[。！？!?；;]/.test(character))) {
          chunks.push({text: part.join('').trim(), paragraph: paragraph}); part = []; count = 0;
        }
      });
      if (part.length) chunks.push({text: part.join('').trim(), paragraph: paragraph});
    });
    return {chunks: chunks, paragraphs: paragraphs};
  }

  function destroy() {
    if (active) { active.destroy(); active = null; }
  }
  function mount(body, controls, options) {
    if (active && active.body === body && active.controls === controls) { active.showSettings(); return; }
    destroy();
    if (!body || !controls || (body.closest && body.closest('[hidden], .age-gate'))) return;
    options = options || {};
    var doc = controls.ownerDocument || root.document;
    var synth = root.speechSynthesis;
    var supported = !!(synth && typeof synth.getVoices === 'function' && typeof root.SpeechSynthesisUtterance === 'function');
    var nodes = {}, removers = [], voices = [], content = chunksFrom(body), chunks = content.chunks;
    var state = 'idle', index = 0, generation = 0, queue = [], disposed = false, completed = false;
    var hasStarted = false, highlighted = null, heard = new Set(), pickerReturn = null, observer = null, pendingSeek = null;
    ['play', 'pause', 'stop', 'rate', 'toolbar-rate', 'voice', 'status', 'retry', 'settings', 'toolbar', 'toggle', 'choose', 'exit', 'picker', 'paragraph', 'seek', 'picker-close', 'initial-paragraph', 'initial-seek', 'position'].forEach(function (name) {
      nodes[name] = controls.querySelector('[data-speech="' + name + '"]');
    });
    function focus(node) { if (node && node.focus) node.focus({preventScroll: true}); }
    function entry() { return doc.querySelector ? doc.querySelector('[data-action="speech-open"]') : null; }
    function highlight(block) {
      if (highlighted && highlighted.classList) highlighted.classList.remove('speech-current');
      highlighted = block;
      if (highlighted && highlighted.classList) highlighted.classList.add('speech-current');
    }
    function revealParagraph(block) {
      if (!block || !block.getBoundingClientRect || !root.scrollTo) return;
      var progress = root.NightPagesProgress;
      if (progress) progress.suspendLayout();
      var header = doc.querySelector('.site-header');
      var offset = header ? header.getBoundingClientRect().height + 16 : 16;
      var oldBehavior = doc.documentElement.style.scrollBehavior;
      doc.documentElement.style.scrollBehavior = 'auto';
      // Explicit seek only: instant positioning also respects reduced-motion preferences.
      root.scrollTo(0, Math.max(0, root.scrollY + block.getBoundingClientRect().top - offset));
      doc.documentElement.style.scrollBehavior = oldBehavior;
      if (progress) {
        var resume = function () { progress.resumeLayout(null); };
        if (root.requestAnimationFrame) root.requestAnimationFrame(function () { root.requestAnimationFrame(resume); });
        else resume();
      }
    }
    function reserveSpace() {
      if (doc.body && doc.body.style) doc.body.style.setProperty('--speech-space', nodes.toolbar && !nodes.toolbar.hidden ? Math.ceil(nodes.toolbar.getBoundingClientRect().height + 32) + 'px' : '0px');
    }
    function hideToolbar() {
      if (nodes.toolbar) {
        if (nodes.toolbar.contains && nodes.toolbar.contains(doc.activeElement)) focus(entry());
        nodes.toolbar.hidden = true;
      }
      if (nodes.picker) nodes.picker.hidden = true;
      if (nodes.choose) nodes.choose.setAttribute('aria-expanded', 'false');
      hasStarted = false; highlight(null); reserveSpace();
    }
    [nodes.paragraph, nodes['initial-paragraph']].forEach(function (select) {
      if (!select) return;
      content.paragraphs.forEach(function (paragraph) {
        var option = doc.createElement('option');
        option.value = String(paragraph.number - 1);
        option.textContent = '第 ' + paragraph.number + ' 段 · ' + Array.from(paragraph.text).slice(0, 28).join('') + (Array.from(paragraph.text).length > 28 ? '…' : '');
        select.appendChild(option);
      });
      select.value = '0';
    });
    function listen(target, type, handler) {
      if (!target || !target.addEventListener) return;
      target.addEventListener(type, handler);
      removers.push(function () { target.removeEventListener(type, handler); });
    }
    function status(message) {
      if (nodes.status) nodes.status.textContent = message;
    }
    function update() {
      var available = supported && voices.length > 0 && chunks.length > 0;
      controls.setAttribute('data-state', state);
      if (nodes.play) {
        nodes.play.disabled = !available || state === 'playing';
        nodes.play.textContent = state === 'paused' ? '繼續朗讀' : state === 'ended' ? '重新朗讀本章' : '朗讀本章';
      }
      if (nodes.pause) nodes.pause.disabled = state !== 'playing';
      if (nodes.stop) nodes.stop.disabled = state !== 'playing' && state !== 'paused';
      if (nodes.voice) nodes.voice.disabled = !available;
      if (nodes.rate) nodes.rate.disabled = !available;
      if (nodes['toolbar-rate']) nodes['toolbar-rate'].disabled = !available;
      if (nodes.retry) nodes.retry.disabled = false;
      ['seek', 'initial-seek', 'paragraph', 'initial-paragraph'].forEach(function (name) { if (nodes[name]) nodes[name].disabled = !available; });
      if (nodes.toggle) {
        nodes.toggle.disabled = state !== 'playing' && state !== 'paused';
        nodes.toggle.textContent = state === 'playing' ? '暫停' : '繼續';
      }
      if (nodes.toolbar) nodes.toolbar.hidden = !hasStarted;
      if (nodes.position && chunks[index]) nodes.position.textContent = '第 ' + chunks[index].paragraph.number + '／' + content.paragraphs.length + ' 段';
      reserveSpace();
    }
    function cancel() {
      generation += 1;
      if (queue.length && supported) {
        queue.forEach(function (item) { item.onend = item.onerror = item.onstart = null; });
        queue.length = 0;
        try { synth.cancel(); } catch (_) {}
      }
    }
    function selectedVoice() {
      var value = nodes.voice ? nodes.voice.value : '';
      return voices.find(function (voice) { return voice.voiceURI === value; }) || voices[0];
    }
    function refreshVoices() {
      if (disposed) return;
      var previous = nodes.voice ? nodes.voice.value : '';
      try { voices = supported ? synth.getVoices().filter(chinese) : []; }
      catch (_) { voices = []; }
      voices.sort(function (a, b) { return rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)); });
      if (nodes.voice) {
        while (nodes.voice.firstChild) nodes.voice.removeChild(nodes.voice.firstChild);
        voices.forEach(function (voice) {
          var option = doc.createElement('option');
          option.value = voice.voiceURI; option.textContent = voice.name + ' · ' + voice.lang + '（本機）';
          nodes.voice.appendChild(option);
        });
        if (voices.length) nodes.voice.value = voices.some(function (voice) { return voice.voiceURI === previous; }) ? previous : voices[0].voiceURI;
      }
      if (!supported || !voices.length || !chunks.length) {
        cancel(); state = 'unavailable'; hideToolbar();
        if (nodes.settings) nodes.settings.hidden = false;
        status(!supported ? '這個瀏覽器未支援章節朗讀。請使用支援語音朗讀的瀏覽器。' : !chunks.length ? '本章沒有可朗讀的正文。' : '未找到本機中文語音。請先在裝置設定下載中文語音，再按「重新偵測語音」。');
      } else if (state === 'unavailable' || state === 'idle') {
        state = 'idle'; status('使用裝置上的本機中文語音。按「朗讀本章」開始。');
      }
      update();
    }
    var rate;
    function setRate(value) {
      var number = Number(value);
      rate = RATES.indexOf(number) >= 0 ? number : 1;
      if (nodes.rate) nodes.rate.value = String(rate);
      if (nodes['toolbar-rate']) nodes['toolbar-rate'].value = String(rate);
    }
    function background() { return doc.visibilityState === 'hidden' || doc.hidden; }
    function speakChunk() {
      if (disposed || state !== 'playing') return;
      if (index >= chunks.length) {
        state = 'ended'; hideToolbar();
        if (nodes.settings) nodes.settings.hidden = false;
        status('本章朗讀完畢。'); update();
        if (!completed && heard.size === chunks.length) {
          completed = true;
          if (typeof options.onComplete === 'function') { try { options.onComplete(); } catch (_) {} }
        }
        // Reaching the end after a seek still offers the next chapter.
        if (typeof options.onEnd === 'function') options.onEnd({voiceURI: selectedVoice().voiceURI, rate: rate});
        return;
      }
      var voice = selectedVoice();
      // Voice lists can change after the user presses play. Never use a remote/default fallback.
      if (!chinese(voice)) { refreshVoices(); return; }
      // Give the native queue a short runway when background JS callbacks are delayed.
      // index always refers to the first unfinished sentence, never the last queued one.
      var limit = background() ? 6 : 1;
      while (state === 'playing' && queue.length < limit && index + queue.length < chunks.length) {
        enqueue(voice, chunks[index + queue.length]);
      }
    }
    function enqueue(voice, chunk) {
      var token = generation;
      var started = false;
      var current = new root.SpeechSynthesisUtterance(chunk.text);
      queue.push(current);
      current.voice = voice; current.lang = voice.lang; current.rate = rate; current.pitch = 1; current.volume = 1;
      current.onstart = function () {
        if (disposed || token !== generation || state !== 'playing' || queue[0] !== current) return;
        started = true;
        var firstStart = !hasStarted;
        hasStarted = true;
        var settingsFocused = nodes.settings && nodes.settings.contains && nodes.settings.contains(doc.activeElement);
        if (nodes.settings && firstStart) nodes.settings.hidden = true;
        highlight(chunks[index].paragraph.block); update();
        if (settingsFocused && firstStart) focus(nodes.toggle);
        if (pendingSeek) { var selected = pendingSeek; pendingSeek = null; revealParagraph(selected); }
        status('正在朗讀 · 第 ' + chunks[index].paragraph.number + '／' + content.paragraphs.length + ' 段');
      };
      current.onend = function () {
        if (disposed || token !== generation || state !== 'playing' || queue[0] !== current) return;
        // Some installed engines report an end without ever starting speech.
        // Do not skip the sentence or mark a chapter read for that failure.
        if (!started) {
          cancel(); state = 'paused';
          status('語音未能開始朗讀。請選擇另一個本機中文語音，再按「繼續朗讀」。'); update(); return;
        }
        current.onstart = current.onend = current.onerror = null;
        heard.add(index); queue.shift(); index += 1; speakChunk();
      };
      current.onerror = function () {
        if (disposed || token !== generation || state !== 'playing' || queue.indexOf(current) < 0) return;
        cancel(); state = 'paused'; status('朗讀中斷。可按「繼續朗讀」重試本句，或重新偵測本機語音。'); update();
      };
      try { synth.speak(current); }
      catch (_) { current.onerror(); }
    }
    function play() {
      if (disposed || state === 'playing') return;
      if (!supported || !voices.length || !chunks.length) { refreshVoices(); return; }
      if (state === 'ended') { index = 0; completed = false; heard.clear(); }
      cancel(); state = 'playing'; update();
      if (synth.paused && synth.resume) { try { synth.resume(); } catch (_) {} }
      status('準備朗讀 · 第 ' + chunks[index].paragraph.number + '／' + content.paragraphs.length + ' 段'); speakChunk();
    }
    function pause(message) {
      if (state !== 'playing') return;
      cancel(); state = 'paused'; status(message || '已暫停，繼續時會從本句開始。'); update();
    }
    function stop() {
      cancel(); index = 0; completed = false; pendingSeek = null; heard.clear(); hideToolbar(); state = voices.length ? 'idle' : 'unavailable';
      if (nodes.settings) nodes.settings.hidden = false;
      status('已停止。再次朗讀會從本章開頭開始。'); update();
    }
    function seek(select) {
      var paragraph = content.paragraphs[Number(select && select.value)];
      if (!paragraph || disposed || !supported || !voices.length) return;
      cancel(); index = paragraph.start; state = 'paused'; pendingSeek = paragraph.block;
      if (nodes.picker) nodes.picker.hidden = true;
      if (nodes.choose) nodes.choose.setAttribute('aria-expanded', 'false');
      if (hasStarted) focus(nodes.choose);
      play();
    }
    listen(nodes.play, 'click', play);
    listen(nodes.pause, 'click', function () { pause(); });
    listen(nodes.stop, 'click', stop);
    listen(nodes.retry, 'click', refreshVoices);
    listen(nodes.toggle, 'click', function () { if (state === 'playing') pause(); else play(); });
    listen(nodes.choose, 'click', function () {
      if (!nodes.picker) return;
      pickerReturn = nodes.choose; nodes.picker.hidden = false;
      nodes.choose.setAttribute('aria-expanded', 'true');
      if (nodes.paragraph && chunks[index]) nodes.paragraph.value = String(chunks[index].paragraph.number - 1);
      reserveSpace(); focus(nodes.paragraph);
    });
    function closePicker() { if (nodes.picker) nodes.picker.hidden = true; if (nodes.choose) nodes.choose.setAttribute('aria-expanded', 'false'); reserveSpace(); focus(pickerReturn); }
    listen(nodes['picker-close'], 'click', closePicker);
    listen(nodes.seek, 'click', function () { seek(nodes.paragraph); });
    listen(nodes['initial-seek'], 'click', function () { seek(nodes['initial-paragraph']); });
    listen(nodes.picker, 'keydown', function (event) { if (event.key === 'Escape') { event.preventDefault(); closePicker(); } });
    listen(nodes.exit, 'click', function () {
      stop(); destroy(); controls.hidden = true;
      var button = entry(); if (button) button.setAttribute('aria-expanded', 'false'); focus(button);
    });
    setRate(loadRate());
    [nodes.rate, nodes['toolbar-rate']].forEach(function (node) {
      listen(node, 'change', function () {
        setRate(node.value);
        saveRate(rate);
        if (state === 'playing') { cancel(); speakChunk(); }
      });
    });
    listen(nodes.voice, 'change', function () { pause('設定已更新。按「繼續朗讀」從本句開始。'); });
    listen(synth, 'voiceschanged', refreshVoices);
    listen(doc, 'visibilitychange', function () {
      if (state !== 'playing') return;
      if (background()) { speakChunk(); return; }
      // Some systems drop or pause speech without sending an error. Let pending
      // speech events arrive first, then offer a one-tap retry at the same sentence.
      var token = generation;
      root.setTimeout(function () {
        if (disposed || token !== generation || state !== 'playing' || background()) return;
        if (synth.paused || (synth.speaking === false && synth.pending === false)) {
          pause('裝置中斷了朗讀。按「繼續」可從本句重新開始。');
        }
      }, 400);
    });
    listen(root, 'pagehide', function () { pause(); });
    listen(root, 'resize', reserveSpace);
    if (root.ResizeObserver && nodes.toolbar) { observer = new root.ResizeObserver(reserveSpace); observer.observe(nodes.toolbar); }
    active = {body: body, controls: controls, showSettings: function () { if (nodes.settings) nodes.settings.hidden = false; }, destroy: function () {
      if (disposed) return;
      disposed = true; cancel(); hideToolbar(); if (observer) observer.disconnect();
      if (nodes.settings) nodes.settings.hidden = false;
      controls.hidden = true;
      var button = entry(); if (button) button.setAttribute('aria-expanded', 'false');
      removers.forEach(function (remove) { remove(); });
    }};
    refreshVoices();
    if (options.continuation) {
      var previous = options.continuation;
      setRate(previous.rate);
      if (nodes.voice && voices.some(function (voice) { return voice.voiceURI === previous.voiceURI; })) {
        nodes.voice.value = previous.voiceURI;
      }
      play();
    }
  }
  root.NightPagesSpeech = {mount: mount, destroy: destroy};
})(window);
