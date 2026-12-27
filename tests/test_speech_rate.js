// Each new reader runs the speech module afresh, sharing only browser storage.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/assets/reader-speech.js'), 'utf8');
function reader(localStorage) {
  const spoken = [];
  let current;
  const window = {
    localStorage, document: {createElement: () => ({})}, SpeechSynthesisUtterance: class {},
    speechSynthesis: {
      getVoices: () => [{localService: true, lang: 'zh-HK'}],
      speak(item) { current = item; spoken.push(item.rate); item.onstart(); },
      cancel() {}
    }
  };
  vm.runInNewContext(source, {window});
  return function chapter(expected) {
    const nodes = {};
    for (const name of ['rate', 'toolbar-rate', 'play', 'pause', 'stop', 'initial-seek']) nodes[name] = new EventTarget();
    nodes['initial-paragraph'] = {appendChild() {}};
    const body = {querySelectorAll: () => [{textContent: 'First'}, {textContent: 'Last'}]};
    const controls = {
      querySelector: selector => nodes[selector.split('"')[1]],
      setAttribute() {}
    };
    const check = rate => {
      assert.equal(nodes.rate.value, String(rate));
      assert.equal(nodes['toolbar-rate'].value, String(rate));
    };
    const calls = {complete: 0, end: 0};
    window.NightPagesSpeech.mount(body, controls, {
      onComplete() { calls.complete++; },
      onEnd() { calls.end++; }
    });
    check(expected);
    assert.deepEqual(spoken, [], 'restoring speed must not start playback');
    return {
      spoken, calls,
      get utterance() { return current; },
      destroy: window.NightPagesSpeech.destroy,
      skipToLast() { nodes['initial-paragraph'].value = '1'; this.click('initial-seek'); },
      click(name) { nodes[name].dispatchEvent(new Event('click')); },
      change(name, rate) {
        nodes[name].value = String(rate);
        nodes[name].dispatchEvent(new Event('change'));
        check(rate);
      }
    };
  };
}

const data = new Map();
const storage = {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
const first = reader(storage)(1);
first.change('rate', 1.25);
const next = reader(storage)(1.25);
next.click('play');
next.change('toolbar-rate', 1.75);
assert.deepEqual(next.spoken, [1.25, 1.75]);
reader(storage)(1.75);
next.click('pause');
next.change('toolbar-rate', 0.75);
assert.deepEqual(next.spoken, [1.25, 1.75], 'changing speed must preserve pause');
reader(storage)(0.75).change('rate', 1);
reader(storage)(1);

reader({getItem: () => '99'})(1);
const blocked = reader({
  getItem() { throw new Error('blocked'); },
  setItem() { throw new Error('blocked'); }
});
blocked(1).change('rate', 2);
const reopened = blocked(2);
reopened.click('play');
assert.deepEqual(reopened.spoken, [2]);
console.log('Speech speed restoration, playback, pause and storage fallback passed');

const full = reader(storage)(1);
for (let play = 1; play <= 2; play++) {
  full.click('play');
  full.utterance.onend();
  assert.deepEqual(full.calls, {complete: play - 1, end: play - 1});
  const finish = full.utterance.onend;
  finish();
  finish(); // Duplicate engine event must not trigger a second prompt.
  assert.deepEqual(full.calls, {complete: play, end: play});
}
const partial = reader(storage)(1);
partial.skipToLast();
partial.utterance.onend();
assert.deepEqual(partial.calls, {complete: 0, end: 1}, 'skipping to the end must not mark the chapter read');

for (const action of ['pause', 'stop', 'error', 'destroy', 'rate']) {
  const chapter = reader({getItem: () => null, setItem() {}})(1);
  chapter.skipToLast();
  const staleEnd = chapter.utterance.onend;
  if (action === 'error') chapter.utterance.onerror();
  else if (action === 'destroy') chapter.destroy();
  else if (action === 'rate') chapter.change('toolbar-rate', 2);
  else chapter.click(action);
  staleEnd();
  assert.deepEqual(chapter.calls, {complete: 0, end: 0}, action);
}
console.log('Speech completion, replay, skipped paragraphs and interruptions passed');
