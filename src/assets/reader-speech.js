/* 夜行紙頁：由讀者啟動的本機中文朗讀。 */
(function (root) {
  'use strict';
  var active = null;
  var RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 3];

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
    var chunks = [];
    blocks.forEach(function (block) {
      if (block.closest && block.closest('[hidden], [aria-hidden="true"], nav, button, select, [data-speech]')) return;
      if ((block.tagName === 'BLOCKQUOTE' || block.tagName === 'LI') && block.querySelector('p, li')) return;
      var text = (typeof block.innerText === 'string' ? block.innerText : block.textContent || '').replace(/\s+/g, ' ').trim();
      var part = [], count = 0;
      Array.from(text).forEach(function (character) {
        part.push(character); count += 1;
        if (count >= 140 || (count >= 36 && /[。！？!?；;]/.test(character))) {
          chunks.push(part.join('').trim()); part = []; count = 0;
        }
      });
      if (part.length) chunks.push(part.join('').trim());
    });
    return chunks.filter(Boolean);
  }

  function destroy() {
    if (active) { active.destroy(); active = null; }
  }
  function mount(body, controls, options) {
    destroy();
    if (!body || !controls || (body.closest && body.closest('[hidden], .age-gate'))) return;
    options = options || {};
    var doc = controls.ownerDocument || root.document;
    var synth = root.speechSynthesis;
    var supported = !!(synth && typeof synth.getVoices === 'function' && typeof root.SpeechSynthesisUtterance === 'function');
    var nodes = {}, removers = [], voices = [], chunks = chunksFrom(body);
    var state = 'idle', index = 0, generation = 0, utterance = null, disposed = false, completed = false;
    ['play', 'pause', 'stop', 'rate', 'voice', 'status', 'retry'].forEach(function (name) {
      nodes[name] = controls.querySelector('[data-speech="' + name + '"]');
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
      if (nodes.retry) nodes.retry.disabled = false;
    }
    function cancel() {
      generation += 1;
      if (utterance && supported) {
        var old = utterance; utterance = null;
        old.onend = old.onerror = old.onstart = null;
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
        cancel(); state = 'unavailable';
        status(!supported ? '這個瀏覽器未支援章節朗讀。請使用支援語音朗讀的瀏覽器。' : !chunks.length ? '本章沒有可朗讀的正文。' : '未找到本機中文語音。請先在裝置設定下載中文語音，再按「重新偵測語音」。');
      } else if (state === 'unavailable' || state === 'idle') {
        state = 'idle'; status('使用裝置上的本機中文語音。按「朗讀本章」開始。');
      }
      update();
    }
    function rate() {
      var value = Number(nodes.rate ? nodes.rate.value : 1);
      return RATES.indexOf(value) >= 0 ? value : 1;
    }
    function speakChunk() {
      if (disposed || state !== 'playing') return;
      if (index >= chunks.length) {
        utterance = null; state = 'ended'; status('本章朗讀完畢。可選擇下一章，再按朗讀。'); update();
        if (!completed) {
          completed = true;
          if (typeof options.onComplete === 'function') { try { options.onComplete(); } catch (_) {} }
        }
        return;
      }
      var voice = selectedVoice();
      // Voice lists can change after the user presses play. Never use a remote/default fallback.
      if (!chinese(voice)) { refreshVoices(); return; }
      var token = generation;
      var started = false;
      var current = new root.SpeechSynthesisUtterance(chunks[index]);
      utterance = current;
      current.voice = voice; current.lang = voice.lang; current.rate = rate(); current.pitch = 1; current.volume = 1;
      current.onstart = function () {
        if (disposed || token !== generation || state !== 'playing') return;
        started = true;
        status('正在朗讀 · ' + (index + 1) + '／' + chunks.length + ' 段');
      };
      current.onend = function () {
        if (disposed || token !== generation || state !== 'playing') return;
        // Some installed engines report an end without ever starting speech.
        // Do not skip the sentence or mark a chapter read for that failure.
        if (!started) {
          cancel(); state = 'paused';
          status('語音未能開始朗讀。請選擇另一個本機中文語音，再按「繼續朗讀」。'); update(); return;
        }
        current.onstart = current.onend = current.onerror = null;
        utterance = null; index += 1; speakChunk();
      };
      current.onerror = function () {
        if (disposed || token !== generation || state !== 'playing') return;
        cancel(); state = 'paused'; status('朗讀中斷。可按「繼續朗讀」重試本句，或重新偵測本機語音。'); update();
      };
      try { synth.speak(current); }
      catch (_) { current.onerror(); }
    }
    function play() {
      if (disposed || state === 'playing') return;
      if (!supported || !voices.length || !chunks.length) { refreshVoices(); return; }
      if (state === 'ended') { index = 0; completed = false; }
      cancel(); state = 'playing'; update();
      status('準備朗讀 · ' + (index + 1) + '／' + chunks.length + ' 段'); speakChunk();
    }
    function pause(message) {
      if (state !== 'playing') return;
      cancel(); state = 'paused'; status(message || '已暫停，繼續時會從本句開始。'); update();
    }
    function stop() {
      cancel(); index = 0; completed = false; state = voices.length ? 'idle' : 'unavailable';
      status('已停止。再次朗讀會從本章開頭開始。'); update();
    }
    listen(nodes.play, 'click', play);
    listen(nodes.pause, 'click', function () { pause(); });
    listen(nodes.stop, 'click', stop);
    listen(nodes.retry, 'click', refreshVoices);
    [nodes.rate, nodes.voice].forEach(function (node) {
      listen(node, 'change', function () { pause('設定已更新。按「繼續朗讀」從本句開始。'); });
    });
    listen(synth, 'voiceschanged', refreshVoices);
    listen(doc, 'visibilitychange', function () {
      if (doc.visibilityState === 'hidden' || doc.hidden) pause('已暫停。返回頁面後按「繼續朗讀」，會從本句開始。');
    });
    listen(root, 'pagehide', function () { pause(); });
    active = {destroy: function () {
      if (disposed) return;
      disposed = true; cancel(); removers.forEach(function (remove) { remove(); });
    }};
    refreshVoices();
  }
  root.NightPagesSpeech = {mount: mount, destroy: destroy};
})(window);
