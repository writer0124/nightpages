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
  publicBase = legacy, actualBase = publicBase, tabStorage = new Map(), browser = {}) {
  const requests = [];
  const notices = [];
  const asStorage = map => ({
    getItem: key => map.get(key) ?? null,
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
  const context = vm.createContext({document, location, window,
    navigator: {onLine: true, globalPrivacyControl, ...browser}, URL});
  const load = () => vm.runInContext(source, context);
  load();
  return {window, location, requests, notices, load};
}

for (const route of ['books/restricted/', 'books/restricted/chapter/']) {
  const {window, requests, notices} = fixture(route, true);
  window.NightPagesCountChapter({analyticsRestricted: true, default: {title: '確認後的受限標題'}});
  assert.deepEqual(requests, []);
  assert.deepEqual(notices, []);
}
assert.deepEqual(fixture('', undefined).requests, []);

const preference = 'night_pages_statistics_enabled_v1';
const legacyOptOut = 'night_pages_statistics_opt_out';
const controls = page => {
  const children = page.notices[0].children;
  return {button: children.find(node => node.tag === 'button'), status: children.find(node => node.tag === 'span')};
};
const {window, location, requests, notices} = fixture('index.html?token=123#private', false,
  new Map([[preference, '1']]));
assert.equal(notices.length, 1);
assert.equal(requests.length, 1);
assert.deepEqual([...requests[0].url.searchParams.keys()].sort(), ['p', 'r', 'rnd', 't']);
assert.equal(requests[0].url.searchParams.get('p'), '/nightpages/');
assert.equal(requests[0].url.searchParams.get('r'), 'https://source.example.test');
assert.equal(requests[0].options.credentials, 'omit');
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
assert.match(first.notices[0].children[0].textContent, /預設.*本頁路徑、標題/);
assert.equal(first.requests.length, 1);
assert.equal(storage.size, 0);
first.load();
assert.equal(first.requests.length, 1);
assert.equal(first.notices.length, 1);
assert.equal(controls(first).button.textContent, '停用造訪統計');
controls(first).button.click();
assert.equal(storage.get(preference), '0');
assert.equal(controls(first).status.textContent, '目前不統計。');
first.window.NightPagesCountChapter({analyticsRestricted: false, default: {title: '當前頁內章節'}});
assert.equal(first.requests.length, 1);
const optedOut = fixture('', false, storage);
assert.equal(optedOut.requests.length, 0);
assert.equal(controls(optedOut).button.textContent, '啟用造訪統計');
controls(optedOut).button.click();
assert.equal(storage.get(preference), '1');
assert.equal(controls(optedOut).status.textContent, '已啟用，從下次造訪開始統計。');
assert.equal(optedOut.requests.length, 0);
optedOut.window.NightPagesCountChapter({analyticsRestricted: false, default: {title: '下一個公開章節'}});
assert.equal(optedOut.requests.length, 1);
const enabled = fixture('', false, storage);
assert.equal(enabled.requests.length, 1);
assert.equal(controls(enabled).status.textContent, '已啟用造訪統計。');
assert.equal(fixture('', false, new Map(), true).requests.length, 0);
assert.equal(fixture('', false, new Map([[preference, '1']]), true).requests.length, 0);
assert.equal(fixture('', false, new Map([[legacyOptOut, '0']])).requests.length, 1);
assert.equal(fixture('', false, new Map([[legacyOptOut, '1']])).requests.length, 0);
const oldPreference = new Map([[preference, '1'], [legacyOptOut, '1']]);
const previouslyOptedOut = fixture('', false, oldPreference);
assert.equal(previouslyOptedOut.requests.length, 0);
controls(previouslyOptedOut).button.click();
assert.equal(oldPreference.has(legacyOptOut), false);
assert.equal(previouslyOptedOut.requests.length, 0);
assert.equal(fixture('', false, oldPreference).requests.length, 1);
const consent = new Map([[preference, '1']]);
assert.equal(fixture('books/public/chapter/index.html', false, consent, false, custom)
  .requests[0].url.searchParams.get('p'), '/books/public/chapter/');
assert.equal(fixture('', false, consent, false, custom, legacy).requests.length, 0);
assert.equal(fixture('', false, consent, false, custom, 'http://nightpages.hk/').requests.length, 0);
assert.equal(fixture('', false, consent, false, custom, 'https://www.nightpages.hk/').requests.length, 0);
assert.equal(fixture('', false, consent, false, legacy, 'https://writer0124.github.io/nightpages-other/').requests.length, 0);
assert.equal(fixture('', false, consent, true, custom).requests.length, 0);
assert.equal(fixture('books/restricted/', true, consent, false, custom).requests.length, 0);
assert.equal(fixture('', false, new Map(), false, custom, custom, new Map(), {onLine: false}).requests.length, 0);
assert.equal(fixture('', false, new Map(), false, custom, custom, new Map(), {webdriver: true}).requests.length, 0);

const pendingPreference = 'night_pages_statistics_withdrawal_pending_v1';
const publicChapter = {analyticsRestricted: false, default: {title: '公開章節'}};
const blocked = () => { throw new Error('Storage is blocked'); };
const openPublicPage = (persistent, tab, gpc = false) =>
  fixture('', false, persistent, gpc, custom, custom, tab);

const unreadable = new Map();
unreadable.get = blocked;
const unreadablePage = openPublicPage(unreadable);
assert.equal(unreadablePage.requests.length, 0);
assert.equal(controls(unreadablePage).button.hidden, true);
assert.match(controls(unreadablePage).status.textContent, /本頁不統計/);

const blockedLegacyRemoval = new Map([[legacyOptOut, '1']]);
blockedLegacyRemoval.delete = () => {};
const blockedLegacyPage = openPublicPage(blockedLegacyRemoval);
controls(blockedLegacyPage).button.click();
assert.match(controls(blockedLegacyPage).status.textContent, /本頁不統計/);
assert.equal(openPublicPage(blockedLegacyRemoval).requests.length, 0);

const blockedEnable = new Map([[preference, '0']]);
blockedEnable.set = () => {};
const blockedEnablePage = openPublicPage(blockedEnable);
controls(blockedEnablePage).button.click();
blockedEnablePage.window.NightPagesCountChapter(publicChapter);
assert.match(controls(blockedEnablePage).status.textContent, /本頁不統計/);
assert.equal(blockedEnablePage.requests.length, 0);
assert.equal(openPublicPage(blockedEnable).requests.length, 0);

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

const rejectWrites = new Map();
const tab = new Map();
rejectWrites.delete = blocked;
// A storage adapter can also discard a write without raising an exception.
rejectWrites.set = () => {};
const withdrawalPage = openPublicPage(rejectWrites, tab);
assert.equal(withdrawalPage.requests.length, 1);
controls(withdrawalPage).button.click();
assert.equal(rejectWrites.has(preference), false);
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
