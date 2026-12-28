'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const clickHandlers = [];
const toast = {classList: {add() {}}};
const document = {
  readyState: 'loading',
  preview: false,
  getElementById(id) {
    if (id === 'preview-pages') return this.preview ? {} : null;
    if (id === 'app-toast') return toast;
    return null;
  },
  addEventListener(name, handler) {
    if (name === 'click') clickHandlers.push(handler);
  },
  createElement(tag) {
    assert.equal(tag, 'textarea');
    return {
      setAttribute(name, value) { this[name] = value; },
      focus() { this.focused = true; },
      select() { this.selected = true; },
      remove() { this.removed = true; }
    };
  },
  execCommand(command) {
    assert.equal(command, 'copy');
    return this.legacyCopy;
  }
};
const context = vm.createContext({
  document, window: {}, location: {}, navigator: {}, URL, innerWidth: 400,
  addEventListener() {}, clearTimeout() {}, setTimeout() {}
});
for (const filename of ['reading-state.js', 'app.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/assets', filename), 'utf8'), context);
}

const site = 'https://example.test/nightpages';
const bookPath = '/books/a-book/';
const chapterPath = bookPath + 'a-chapter/';
const preview = 'file:///novels/preview.html';
const personalState = '?resume=1&bookmark=private#section-3';
const canonicalURL = context.window.NightPagesNavigation.canonicalURL;

function open(href, single = false) {
  context.location.href = href;
  document.preview = single;
}

function shareControl(scope) {
  const fields = [];
  const row = {
    appendChild(field) { fields.push(field); },
    querySelector(selector) {
      assert.equal(selector, '.copy-fallback');
      return fields.find(field => !field.removed) || null;
    }
  };
  const button = {
    dataset: {action: 'copy-link'},
    closest(selector) { return selector === '.share-row' ? row : null; }
  };
  if (scope) button.dataset.copyScope = scope;
  const target = {closest(selector) { return selector === '[data-action]' ? button : null; }};
  return {fields, click() { for (const handler of clickHandlers) handler({target}); }};
}

async function testShareLinks() {
  open(site + bookPath + personalState);
  assert.equal(canonicalURL(), site + bookPath);
  open(site + chapterPath + 'index.html' + personalState);
  assert.equal(canonicalURL(), site + chapterPath + 'index.html');
  open(preview + '?personal=private#' + bookPath + personalState, true);
  assert.equal(canonicalURL(), preview + '#' + bookPath);
  open(preview + '#/unknown/#section-3', true);
  assert.equal(canonicalURL(), preview);

  const copied = [];
  context.navigator.clipboard = {writeText(value) { copied.push(value); return Promise.resolve(); }};
  const book = shareControl('book');
  const chapter = shareControl();
  open(site + bookPath + 'index.html' + personalState);
  book.click();
  await Promise.resolve();
  assert.deepEqual(book.fields, []);
  assert.equal(copied.at(-1), site + bookPath + 'index.html');
  assert.equal(toast.textContent, '已複製本書固定連結');

  open(preview + '#' + chapterPath + personalState, true);
  chapter.click();
  await Promise.resolve();
  assert.deepEqual(chapter.fields, []);
  assert.equal(copied.at(-1), preview + '#' + chapterPath);
  assert.equal(toast.textContent, '已複製本章固定連結');

  context.navigator.clipboard.writeText = () => Promise.reject(new Error('Clipboard denied'));
  document.legacyCopy = false;
  open(preview + '#' + bookPath + personalState, true);
  book.click();
  await Promise.resolve();
  assert.equal(book.fields.length, 1);
  const [bookField] = book.fields;
  assert.equal(bookField.value, preview + '#' + bookPath);
  assert.equal(bookField['aria-label'], '本書連結，請手動複製');
  assert.ok(bookField.focused && bookField.selected && !bookField.removed);
  assert.equal(toast.textContent, '請在連結欄長按或按 Ctrl/Cmd+C 複製');
  book.click();
  await Promise.resolve();
  assert.deepEqual(book.fields, [bookField]);

  delete context.navigator.clipboard;
  document.legacyCopy = true;
  open(site + chapterPath + personalState);
  chapter.click();
  const [chapterField] = chapter.fields;
  assert.equal(chapterField.value, site + chapterPath);
  assert.equal(chapterField['aria-label'], '本章連結，請手動複製');
  assert.ok(chapterField.removed);
  assert.equal(toast.textContent, '已複製本章固定連結');
  console.log('Book and chapter canonical URLs, clipboard, legacy copy and manual fallback passed');
}

testShareLinks().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
