// Run the actual application in a small fake DOM with a controllable clock.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const docEvents = {}, events = {};
const shelf = {dataset: {newMax: '2', newDays: '30'}, querySelectorAll: () => candidates};
const document = {
  readyState: 'loading', hidden: false,
  querySelector: selector => selector.includes('.catalog-list') ? shelf : null,
  addEventListener(name, fn) { docEvents[name] = fn; }
};
let now, timer, delay;
const context = {
  document, window: {}, Date: {now: () => now, parse: Date.parse},
  addEventListener(name, fn) { (events[name] ||= []).push(fn); },
  setTimeout(fn, ms) { timer = fn; delay = ms; return 1; },
  clearTimeout() { timer = undefined; }
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/assets/app.js'), 'utf8'), context);
function badge(slug, published) { return {dataset: {slug, published}, hidden: true}; }
const initial = badge('hou-lai-hai-you-ni', '2026-12-24');
const candidates = [initial];
const visible = () => candidates.filter(b => !b.hidden).map(b => b.dataset.slug);
for (const [date, active] of [['2026-12-23', false], ['2026-12-24', true],
                               ['2027-01-22', true], ['2027-01-23', false]]) {
  now = Date.parse(date + 'T00:00:00+08:00');
  docEvents.visibilitychange();
  assert.equal(!initial.hidden, active, date);
}
now = Date.parse('2027-01-22T15:59:59.999Z');
events.pageshow[0]();
assert.equal(delay, 1);
assert.equal(initial.hidden, false);
now++;
timer();
assert.equal(initial.hidden, true);
now = Date.parse('2026-12-25T00:00:00Z');
candidates.push(badge('b', '2026-12-25'), badge('c', '2026-12-25'), badge('a', '2026-12-25'),
                badge('future', '2026-12-26'), badge('bad', 'not-a-date'));
docEvents.visibilitychange();
assert.deepEqual(visible(), ['b', 'a']);
now += 86400000;
timer();
assert.deepEqual(visible(), ['a', 'future']);
shelf.dataset.newMax = '1';
docEvents.visibilitychange();
assert.deepEqual(visible(), ['future']);
console.log('NEW dates, HK midnight, pageshow, visibility, quota, ties and future dates passed');
