'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const endpoint = 'https://stats.example.test/count';
const template = fs.readFileSync(path.join(__dirname, '../src/assets/goatcounter.js'), 'utf8');
const legacy = 'https://writer0124.github.io/nightpages/';
const custom = 'https://nightpages.hk/';

function fixture(route, restricted, storage = new Map(), globalPrivacyControl = false,
  publicBase = legacy, actualBase = publicBase, tabStorage = new Map()) {
  const requests = [];
  const notices = [];
  const asStorage = map => ({
    getItem: key => map.get(key),
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key)
  });
  const window = {
    fetch(url, options) { requests.push({url: new URL(url), options}); },
    localStorage: asStorage(storage),
    sessionStorage: asStorage(tabStorage)
  };
  window.top = window.self = window;
  const {origin, pathname: basePath} = new URL(publicBase);
  const source = template.replace('__GOATCOUNTER_CONFIG__', JSON.stringify({endpoint, origin, basePath}));
  const location = new URL(route, actualBase);
  const nodes = new Map([
    ['paper-page', {textContent: JSON.stringify({analyticsRestricted: restricted})}],
    ['footer-inner', {appendChild(node) { notices.push(node); nodes.set(node.id, node); }}]
  ]);
  const document = {
    getElementById(id) { return nodes.get(id); },
    createElement(tag) {
      return {tag, children: [], setAttribute() {}, appendChild(node) {this.children.push(node);}, addEventListener(type, handler) {this[type] = handler;}};
    },
    title: '公開頁',
    referrer: 'https://source.example.test/secret?token=123'
  };
  vm.runInNewContext(source, {document, location, window, navigator: {onLine: true, globalPrivacyControl}, URL});
  return {window, location, requests, notices};
}

for (const route of ['books/restricted/', 'books/restricted/chapter/']) {
  const {window, requests, notices} = fixture(route, true);
  window.NightPagesCountChapter({analyticsRestricted: true, default: {title: '確認後的受限標題'}});
  assert.deepEqual(requests, []);
  assert.deepEqual(notices, []);
}
assert.deepEqual(fixture('', undefined).requests, []);

const preference = 'night_pages_statistics_enabled_v1';
const {window, location, requests, notices} = fixture('index.html', false, new Map([[preference, '1']]));
assert.equal(notices.length, 1);
assert.equal(requests.length, 1);
assert.equal(requests[0].url.searchParams.get('p'), '/nightpages/');
assert.equal(requests[0].url.searchParams.get('r'), 'https://source.example.test');
assert.equal(requests[0].options.referrerPolicy, 'no-referrer');
location.pathname = '/nightpages/books/restricted/chapter/';
window.NightPagesCountChapter({analyticsRestricted: true, default: {title: '受限標題'}});
assert.equal(requests.length, 1);
location.pathname = '/nightpages/books/public/chapter/';
window.NightPagesCountChapter({analyticsRestricted: false, default: {title: '公開章節'}});
assert.equal(requests.length, 2);
assert.equal(requests[1].url.searchParams.get('t'), '公開章節');
assert.equal(requests[1].url.searchParams.has('r'), false);
const storage = new Map();
const first = fixture('', false, storage);
assert(first.notices[0].children[0].textContent.includes('本頁路徑、標題'));
assert.equal(first.requests.length, 0);
first.notices[0].children.find(node => node.tag === 'button').click();
assert.equal(first.notices[0].children.find(node => node.tag === 'span').textContent, '已啟用，從下次造訪開始統計。');
assert.equal(first.requests.length, 0);
first.window.NightPagesCountChapter({analyticsRestricted: false, default: {title: '當前頁內章節'}});
assert.equal(first.requests.length, 1);
const enabled = fixture('', false, storage);
assert.equal(enabled.requests.length, 1);
assert.equal(enabled.notices[0].children.find(node => node.tag === 'span').textContent, '已啟用造訪統計。');
enabled.notices[0].children.find(node => node.tag === 'button').click();
assert.equal(enabled.notices[0].children.find(node => node.tag === 'span').textContent, '目前不統計。');
const optedOut = fixture('', false, storage);
assert.equal(optedOut.requests.length, 0);
assert.equal(fixture('', false, new Map([[preference, '1']]), true).requests.length, 0);
assert.equal(fixture('', false, new Map([['night_pages_statistics_opt_out', '0']])).requests.length, 0);
const consent = new Map([[preference, '1']]);
assert.equal(fixture('books/public/chapter/index.html', false, consent, false, custom)
  .requests[0].url.searchParams.get('p'), '/books/public/chapter/');
assert.equal(fixture('', false, consent, false, custom, legacy).requests.length, 0);
assert.equal(fixture('', false, consent, false, custom, 'http://nightpages.hk/').requests.length, 0);
assert.equal(fixture('', false, consent, false, custom, 'https://www.nightpages.hk/').requests.length, 0);
assert.equal(fixture('', false, consent, false, legacy, 'https://writer0124.github.io/nightpages-other/').requests.length, 0);
assert.equal(fixture('', false, consent, true, custom).requests.length, 0);
assert.equal(fixture('books/restricted/', true, consent, false, custom).requests.length, 0);

const pendingPreference = 'night_pages_statistics_withdrawal_pending_v1';
const publicChapter = {analyticsRestricted: false, default: {title: '公開章節'}};
const blocked = () => { throw new Error('Storage is blocked'); };
const openPublicPage = (persistent, tab, gpc = false) =>
  fixture('', false, persistent, gpc, custom, custom, tab);
const controls = page => {
  const children = page.notices[0].children;
  return {button: children.find(node => node.tag === 'button'), status: children.find(node => node.tag === 'span')};
};

const rejectRemoval = new Map([[preference, '1']]);
rejectRemoval.delete = blocked;
const removalPage = openPublicPage(rejectRemoval);
assert.equal(removalPage.requests.length, 1);
controls(removalPage).button.click();
assert.equal(rejectRemoval.get(preference), '0');
assert.equal(controls(removalPage).status.textContent, '目前不統計。');
removalPage.window.NightPagesCountChapter(publicChapter);
assert.equal(removalPage.requests.length, 1);
assert.equal(openPublicPage(rejectRemoval).requests.length, 0);

const rejectWrites = new Map([[preference, '1']]);
const tab = new Map();
rejectWrites.delete = blocked;
// A storage adapter can also discard a write without raising an exception.
rejectWrites.set = () => {};
const withdrawalPage = openPublicPage(rejectWrites, tab);
assert.equal(withdrawalPage.requests.length, 1);
controls(withdrawalPage).button.click();
assert.equal(rejectWrites.get(preference), '1');
assert.deepEqual([...tab], [[pendingPreference, '1']]);
assert.match(controls(withdrawalPage).status.textContent, /已送出的統計請求無法收回/);
assert.match(controls(withdrawalPage).status.textContent, /其他分頁仍可能統計/);
withdrawalPage.window.NightPagesCountChapter(publicChapter);
assert.equal(withdrawalPage.requests.length, 1);

const nextPage = openPublicPage(rejectWrites, tab);
const retry = controls(nextPage);
assert.equal(retry.button.textContent, '重試撤回造訪統計');
assert.equal(retry.button.hidden, false);
nextPage.window.NightPagesCountChapter(publicChapter);
assert.equal(nextPage.requests.length, 0);
assert.equal(openPublicPage(rejectWrites).requests.length, 1);
const gpcPage = openPublicPage(rejectWrites, tab, true);
assert.equal(gpcPage.requests.length, 0);
assert.equal(controls(gpcPage).button.hidden, true);
assert.match(controls(gpcPage).status.textContent, /全球私隱控制/);
assert.equal(tab.get(pendingPreference), '1');

rejectWrites.set = Map.prototype.set;
retry.button.click();
assert.equal(rejectWrites.get(preference), '0');
assert.equal(tab.size, 0);
assert.equal(retry.status.textContent, '目前不統計。');
assert.equal(nextPage.requests.length, 0);
assert.equal(openPublicPage(rejectWrites).requests.length, 0);

const unavailableTabStorage = new Map();
unavailableTabStorage.get = unavailableTabStorage.set = blocked;
rejectWrites.set(preference, '1');
rejectWrites.set = blocked;
const noTabFallback = openPublicPage(rejectWrites, unavailableTabStorage);
assert.equal(noTabFallback.requests.length, 1);
controls(noTabFallback).button.click();
assert.match(controls(noTabFallback).status.textContent, /已送出的統計請求無法收回/);
assert.match(controls(noTabFallback).status.textContent, /重新載入或開啟下一頁後可能恢復統計/);
noTabFallback.window.NightPagesCountChapter(publicChapter);
assert.equal(noTabFallback.requests.length, 1);
assert.equal(openPublicPage(rejectWrites, unavailableTabStorage).requests.length, 1);

console.log('Public visits, restricted pages, persistent statistics choice and privacy preference passed');
