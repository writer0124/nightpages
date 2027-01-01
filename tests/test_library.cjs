/* Run after python build.py --release, with Playwright and Chromium available. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');
const jsQR = require('jsqr');

const project = path.resolve(__dirname, '..');
const release = path.join(project, 'dist-release');
const publicBase = new URL(process.env.LIBRARY_PUBLIC_BASE || 'https://writer0124.github.io/nightpages/');
const prefix = publicBase.pathname;
const screenshots = process.env.LIBRARY_SCREENSHOTS;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/rss+xml'
};

async function serve(request, response) {
  try {
    const url = new URL(request.url, 'http://localhost');
    assert(url.pathname.startsWith(prefix));
    const relative = url.pathname.slice(prefix.length) + (url.pathname.endsWith('/') ? 'index.html' : '');
    const file = path.join(release, relative);
    assert(file.startsWith(release + path.sep));
    const bytes = await fs.readFile(file);
    response.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    response.end(bytes);
  } catch (_) {
    response.writeHead(404).end();
  }
}

async function screenshot(page, name) {
  if (!screenshots) return;
  await fs.mkdir(screenshots, {recursive: true});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({path: path.join(screenshots, name + '.png')});
}

async function libraryReady(page) {
  await page.waitForFunction(() => typeof window.NightPagesLibrary?.refreshReading === 'function');
}

async function checkQr(page, png, expected) {
  const pixels = await page.evaluate(async encoded => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + encoded;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const crop = image.height === 1500 ? context.getImageData(915, 1228, 263, 256) : context.getImageData(939, 405, 231, 210);
    return {data: Array.from(crop.data), width: crop.width, height: crop.height};
  }, png.toString('base64'));
  assert.equal(jsQR(Uint8ClampedArray.from(pixels.data), pixels.width, pixels.height)?.data, expected);
}

async function position(page, base, slug) {
  await page.goto(base + 'books/' + slug + '/index.html');
  await page.locator('.book-reading-link').click();
  await page.waitForSelector('.reader-body');
  await page.mouse.wheel(0, 800);
  const route = new URL(page.url());
  const chapter = route.pathname.split('/').at(-2);
  const key = 'night_pages_read_v1:' + slug + ':' + chapter;
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.locator, key);
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)).locator, key);
}

async function checkBackup(browser, base) {
  const source = await browser.newPage();
  await source.goto(base);
  const fixture = await source.evaluate(() => {
    const books = JSON.parse(document.getElementById('nightpages-library').textContent);
    const slug = 'habit-of-leaving';
    const [first, second, third] = books[slug].chapters.map(([chapter]) => chapter);
    const now = Date.now();
    const prefix = 'night_pages_read_v1:';
    localStorage.setItem('night_pages_wanted_v1', JSON.stringify([slug, 'who-resonates-sequel-adult']));
    localStorage.setItem('night_pages_followed_v1', JSON.stringify({[slug]: [first, second]}));
    localStorage.setItem(prefix + slug + ':' + first, JSON.stringify({position: .9, read: true, updatedAt: now - 2000}));
    localStorage.setItem(prefix + slug + ':' + second, JSON.stringify({position: .3, fraction: .28, updatedAt: now - 1000, version: 2,
      locator: {index: 1, hash: '0123abcd', offset: .25, before: 'ba987654', after: ''}, prose: 'must not export'}));
    localStorage.setItem(prefix + slug + ':' + third, '{corrupt');
    localStorage.setItem(prefix + 'last:' + slug, JSON.stringify({chapter: second, updatedAt: now - 1000}));
    localStorage.setItem(prefix + 'last:who-resonates-sequel-adult', '{private');
    const thirdTitle = books[slug].chapters[2][1];
    return {slug, first, second, third, thirdTitle, now, prefix};
  });
  await source.getByRole('button', {name: '我的書單'}).click();
  await source.getByRole('button', {name: '備份與恢復', exact: true}).click();
  const download = source.waitForEvent('download');
  await source.getByRole('button', {name: '下載備份'}).click();
  const file = await fs.readFile(await (await download).path());
  const raw = file.toString('utf-8');
  assert(!raw.includes('adult') && !raw.includes('prose') && !raw.includes('must not export'));
  await source.getByText('已略過 1 筆無效紀錄', {exact: true}).waitFor();
  await source.locator('.library-backup-warning').getByText('《習慣離開》 ' + fixture.thirdTitle, {exact: true}).waitFor();
  assert.equal(await source.evaluate(({prefix, slug, third}) => localStorage.getItem(prefix + slug + ':' + third), fixture), '{corrupt');
  await screenshot(source, 'library-backup-skipped');
  const destination = await browser.newPage({viewport: {width: 390, height: 844}});
  await destination.goto(base);
  await destination.evaluate(({slug, first, third, now, prefix}) => {
    localStorage.setItem(prefix + slug + ':' + first, JSON.stringify({position: .5, manualUnread: true, updatedAt: now}));
    localStorage.setItem(prefix + 'last:' + slug, JSON.stringify({chapter: first, updatedAt: now}));
    localStorage.setItem('night_pages_wanted_v1', JSON.stringify(['going-home']));
    localStorage.setItem('night_pages_followed_v1', JSON.stringify({[slug]: [third]}));
  }, fixture);
  await destination.getByRole('button', {name: '我的書單'}).click();
  await destination.getByRole('button', {name: '備份與恢復', exact: true}).click();
  const input = destination.getByLabel('選取備份 JSON 檔案');
  const confirmation = destination.getByRole('button', {name: '確認合併'});
  const select = bytes => input.setInputFiles({name: 'nightpages.json', mimeType: 'application/json', buffer: bytes});
  const corrupt = raw.replace('"version": 1,', '"version": 1, "__proto__": {"polluted":true},');
  await select(Buffer.from(corrupt));
  await destination.getByText('無法驗證這份檔案', {exact: false}).waitFor();
  assert(await confirmation.isHidden());
  await select(Buffer.from(raw.replace('"habit-of-leaving"', '"who-resonates-sequel-adult"')));
  await destination.getByText('無法驗證這份檔案', {exact: false}).waitFor();
  assert(await confirmation.isHidden());
  await select(file);
  await confirmation.waitFor();
  await destination.getByText('閱讀紀錄 2 章', {exact: false}).waitFor();
  await screenshot(destination, 'library-backup-preview');
  const readSecond = ({slug, second, prefix}) => JSON.parse(localStorage.getItem(prefix + slug + ':' + second));
  assert.equal(await destination.evaluate(readSecond, fixture), null);
  await destination.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.rejectBackupWrite && key === 'night_pages_wanted_v1') throw new DOMException('Quota', 'QuotaExceededError');
      return set.call(this, key, value);
    };
    window.rejectBackupWrite = true;
  });
  await confirmation.click();
  await destination.getByText('部分紀錄已合併', {exact: false}).waitFor();
  assert(await confirmation.isVisible());
  const restoredSecond = await destination.evaluate(readSecond, fixture);
  assert.equal(restoredSecond.locator.hash, '0123abcd');
  assert.equal(restoredSecond.locator.before, 'ba987654');
  assert.equal(restoredSecond.fraction, .28);
  await destination.evaluate(() => { window.rejectBackupWrite = false; });
  await confirmation.click();
  await destination.getByText('已合併書單與閱讀紀錄。', {exact: true}).waitFor();
  const restored = await destination.evaluate(({slug, first, prefix}) => ({
    first: JSON.parse(localStorage.getItem(prefix + slug + ':' + first)),
    last: JSON.parse(localStorage.getItem(prefix + 'last:' + slug)),
    wanted: JSON.parse(localStorage.getItem('night_pages_wanted_v1')),
    followed: JSON.parse(localStorage.getItem('night_pages_followed_v1'))[slug]
  }), fixture);
  assert.equal(restored.first.position, .5);
  assert.equal(restored.first.manualUnread, true);
  assert.deepEqual(restored.last, {chapter: fixture.first, updatedAt: fixture.now});
  assert.deepEqual(restored.wanted, ['going-home', fixture.slug]);
  assert.deepEqual(restored.followed, [fixture.third, fixture.first, fixture.second]);
  await destination.evaluate(({slug, second, prefix}) => {
    for (const key of [prefix + slug + ':' + second, prefix + 'last:' + slug,
      'night_pages_wanted_v1', 'night_pages_followed_v1', prefix + 'last:who-resonates-sequel-adult']) {
      localStorage.setItem(key, '{damaged');
    }
  }, fixture);
  await select(file);
  await confirmation.click();
  await destination.getByText('已修復 4 筆損壞的本機紀錄。', {exact: false}).waitFor();
  const recovered = await destination.evaluate(({slug, first, second, prefix}) => ({
    first: JSON.parse(localStorage.getItem(prefix + slug + ':' + first)),
    last: JSON.parse(localStorage.getItem(prefix + 'last:' + slug)),
    wanted: JSON.parse(localStorage.getItem('night_pages_wanted_v1')),
    followed: JSON.parse(localStorage.getItem('night_pages_followed_v1'))[slug],
    untouched: localStorage.getItem(prefix + 'last:who-resonates-sequel-adult'),
    second: JSON.parse(localStorage.getItem(prefix + slug + ':' + second))
  }), fixture);
  assert.equal(recovered.first.position, .5);
  assert.equal(recovered.first.manualUnread, true);
  assert.equal(recovered.last.chapter, fixture.second);
  assert.equal(recovered.second.locator.hash, '0123abcd');
  assert.deepEqual(recovered.wanted, [fixture.slug]);
  assert.deepEqual(recovered.followed, [fixture.first, fixture.second]);
  assert.equal(recovered.untouched, '{damaged');
  await screenshot(destination, 'library-backup-repaired');
  await select(file);
  await confirmation.click();
  await destination.getByText('本機已包含這份備份的紀錄。', {exact: true}).waitFor();

  const guarded = await destination.evaluate(({slug, first, second, third, now, prefix}) => {
    const keys = ['night_pages_wanted_v1', 'night_pages_followed_v1', prefix + slug + ':' + second, prefix + 'last:' + slug];
    localStorage.setItem(keys[0], JSON.stringify(['going-home']));
    localStorage.setItem(keys[1], JSON.stringify({[slug]: [third]}));
    localStorage.removeItem(keys[2]);
    localStorage.setItem(keys[3], JSON.stringify({chapter: first, updatedAt: now - 3000}));
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    window.importSnapshot = () => keys.map(key => get.call(localStorage, key));
    window.rejectImportRead = true;
    Storage.prototype.getItem = function (key) {
      if (this === localStorage && window.rejectImportRead && keys.includes(key)) throw new DOMException('Read blocked', 'SecurityError');
      return get.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && window.rejectChapterWrite && key === keys[2]) throw new DOMException('Quota', 'QuotaExceededError');
      return set.call(this, key, value);
    };
    return window.importSnapshot();
  }, fixture);
  await select(file);
  await confirmation.click();
  await destination.getByText('未能寫入：想讀清單', {exact: true}).waitFor();
  await destination.getByText('未能寫入：追蹤清單', {exact: true}).waitFor();
  assert.deepEqual(await destination.evaluate(() => window.importSnapshot()), guarded);
  await destination.evaluate(() => {
    window.rejectImportRead = false;
    window.rejectChapterWrite = true;
  });
  await confirmation.click();
  await destination.getByText('部分紀錄已合併', {exact: false}).waitFor();
  const partial = await destination.evaluate(() => window.importSnapshot());
  assert.deepEqual(partial.slice(2), guarded.slice(2));
  await destination.getByText('章節紀錄未能儲存', {exact: false}).waitFor();
  assert.deepEqual(JSON.parse(partial[0]), ['going-home', fixture.slug]);
  assert.deepEqual(JSON.parse(partial[1])[fixture.slug], [fixture.third, fixture.first, fixture.second]);
  assert.match(await destination.locator('#last-read-hero .home-resume-link').getAttribute('href'), new RegExp('/' + fixture.first + '/index\\.html'));
  await destination.evaluate(() => { window.rejectChapterWrite = false; });
  await confirmation.click();
  await destination.getByText('已合併書單與閱讀紀錄。', {exact: true}).waitFor();
  const retried = await destination.evaluate(() => window.importSnapshot());
  assert.deepEqual(retried.slice(0, 2), partial.slice(0, 2));
  assert.equal(JSON.parse(retried[2]).locator.hash, '0123abcd');
  assert.equal(JSON.parse(retried[3]).chapter, fixture.second);
  assert.match(await destination.locator('#last-read-hero .home-resume-link').getAttribute('href'), new RegExp('/' + fixture.second + '/index\\.html'));
  await source.close();
  await destination.close();
}

async function checkReadBlockedChoices(browser, base) {
  const page = await browser.newPage({serviceWorkers: 'block'});
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    const wanted = 'night_pages_wanted_v1';
    const followed = 'night_pages_followed_v1';
    localStorage.setItem(wanted, '["going-home"]');
    localStorage.setItem(followed, '{"habit-of-leaving":["chapter-001"]}');
    window.choiceSnapshot = () => [get.call(localStorage, wanted), get.call(localStorage, followed)];
    window.rejectChoiceRead = true;
    Storage.prototype.getItem = function (key) {
      if (this === localStorage && window.rejectChoiceRead && (key === wanted || key === followed)) {
        throw new DOMException('Read blocked', 'SecurityError');
      }
      return get.call(this, key);
    };
  });
  await page.goto(base + 'books/a-lifetime-away/index.html');
  const original = await page.evaluate(() => window.choiceSnapshot());
  const wanted = page.locator('.library-book-tools .library-wanted');
  const follow = page.locator('.library-book-tools .library-follow');
  const dialog = page.getByRole('dialog');
  await wanted.click();
  await follow.click();
  await dialog.getByRole('button', {name: '追蹤連載《一生之遙》', exact: true}).click();
  assert.deepEqual(await page.evaluate(() => window.choiceSnapshot()), original);
  await dialog.getByText('已追蹤，暫無新章', {exact: true}).waitFor();
  await dialog.getByText('無法讀取本機書單。', {exact: false}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await wanted.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => {
    window.rejectChoiceRead = false;
    window.NightPagesLibrary.refreshReading();
  });
  assert.equal(await wanted.getAttribute('aria-pressed'), 'true');
  await page.locator('.book-reading-action').getByText('尚未儲存的書單變更只在本頁有效。').waitFor();
  assert.deepEqual(await page.evaluate(() => window.choiceSnapshot()), original);
  await wanted.click();
  await wanted.click();
  await follow.click();
  await dialog.getByRole('button', {name: '取消追蹤《一生之遙》', exact: true}).click();
  await dialog.getByRole('button', {name: '追蹤連載《一生之遙》', exact: true}).click();
  await dialog.getByText('已追蹤，暫無新章', {exact: true}).waitFor();
  const [savedWanted, savedFollowed] = (await page.evaluate(() => window.choiceSnapshot())).map(JSON.parse);
  assert.deepEqual(savedWanted, ['a-lifetime-away', 'going-home']);
  assert.deepEqual(savedFollowed['habit-of-leaving'], ['chapter-001']);
  assert(savedFollowed['a-lifetime-away'].length > 0);
  await page.close();
}

async function checkDamagedChoices(browser, base) {
  const page = await browser.newPage({serviceWorkers: 'block'});
  const wanted = page.locator('.library-book-tools .library-wanted');
  const follow = page.locator('.library-book-tools .library-follow');
  const dialog = page.getByRole('dialog');
  const keys = ['night_pages_wanted_v1', 'night_pages_followed_v1'];
  const readChoices = () => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const legacyWanted = '["old-book"]';
  const legacyFollowed = '{"old-serial":["old-chapter"]}';
  const cases = [
    {saved: ['["going-home",', '{"habit-of-leaving":'], damaged: [true, true]},
    {saved: ['["going-home",42]', legacyFollowed], damaged: [true, false]},
    {saved: [legacyWanted, '{"habit-of-leaving":[42]}'], damaged: [false, true]},
    {saved: ['null', '[]'], damaged: [true, true]}
  ];
  for (const {saved, damaged} of cases) {
    await page.goto(base + 'books/a-lifetime-away/index.html');
    await page.evaluate(({keys, saved}) => {
      for (const [index, key] of keys.entries()) localStorage.setItem(key, saved[index]);
    }, {keys, saved});
    await page.reload();
    await wanted.click();
    assert.equal(await wanted.getAttribute('aria-pressed'), 'true');
    const [afterWanted, beforeFollow] = await readChoices();
    if (damaged[0]) assert.equal(afterWanted, saved[0]);
    else assert.deepEqual(JSON.parse(afterWanted), ['a-lifetime-away', 'old-book']);
    assert.equal(beforeFollow, saved[1]);
    const list = damaged[0] && damaged[1] ? '想讀清單與追蹤清單' : damaged[0] ? '想讀清單' : '追蹤清單';
    assert((await page.locator('#library-announcement').textContent()).includes('本機' + list + '已損壞。'));
    await follow.click();
    await dialog.getByRole('button', {name: '追蹤連載《一生之遙》', exact: true}).click();
    await dialog.getByText('已追蹤，暫無新章', {exact: true}).waitFor();
    await dialog.getByText('受損清單的變更只在本頁有效', {exact: false}).waitFor();
    const [finalWanted, finalFollowed] = await readChoices();
    assert.equal(finalWanted, afterWanted);
    if (damaged[1]) assert.equal(finalFollowed, saved[1]);
    else {
      const savedFollowed = JSON.parse(finalFollowed);
      assert.deepEqual(savedFollowed['old-serial'], ['old-chapter']);
      assert(savedFollowed['a-lifetime-away'].length > 0);
    }
  }
  await page.close();
}

async function checkOfflineAgePrivacy(browser, base) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}});
  const page = await context.newPage();
  const slug = 'who-resonates-sequel-adult';
  const book = base + 'books/' + slug + '/index.html';
  await page.goto(book);
  await page.locator('[data-action="confirm-age"]').click();
  await page.locator('[data-action="offline-save"]').click();
  await page.waitForFunction(() => document.querySelector('.offline-status')?.textContent.includes('已儲存整本'));
  const saved = async () => {
    await page.waitForFunction(() => typeof window.NightPagesOffline?.status === 'function');
    return page.evaluate(slug => window.NightPagesOffline.status(slug), slug);
  };
  const hasProgress = async () => {
    await page.waitForFunction(() => typeof window.NightPagesProgress?.hasBook === 'function');
    return page.evaluate(slug => window.NightPagesProgress.hasBook(slug), slug);
  };
  assert.equal((await saved()).count, 11);
  assert.equal(await hasProgress(), false);
  await context.setOffline(true);
  await page.goto(base);
  const hide = page.locator('[data-action="hide-age"]:visible').first();
  await hide.click();
  await page.getByRole('dialog').getByText('共 11 頁', {exact: false}).waitFor();
  await screenshot(page, 'library-age-offline-only');
  await page.getByRole('button', {name: '只隱藏', exact: true}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal((await saved()).count, 11);
  assert.equal(await hasProgress(), false);
  await hide.click();
  await page.getByRole('button', {name: '清除整本離線副本並隱藏', exact: true}).click();
  await hide.waitFor({state: 'hidden'});
  assert.equal((await saved()).count, 0);
  await context.setOffline(false);
  await page.evaluate(() => sessionStorage.setItem('paper_shelf_age_18_session_v1', 'confirmed'));
  await page.reload();
  await hide.click();
  await hide.waitFor({state: 'hidden'});
  assert.equal(await page.locator('.library-privacy-dialog[open]').count(), 0);
  await context.close();
}

async function checkLegacyDialogs(browser, base) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}});
  await context.addInitScript(() => Object.defineProperty(window, 'HTMLDialogElement', {value: undefined}));
  const page = await context.newPage();
  await page.goto(base);
  const shelf = page.getByRole('button', {name: '我的書單'});
  await shelf.focus();
  await page.keyboard.press('Enter');
  const library = page.getByRole('dialog', {name: '我的書單'});
  const legacy = page.locator('.library-fallback-dialog');
  await library.waitFor();
  assert.equal(await legacy.count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'library-dialog-heading');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), '備份與恢復');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), '關閉');
  await library.getByRole('button', {name: '備份與恢復'}).click();
  await page.getByRole('dialog', {name: '備份與恢復書單'}).getByRole('button', {name: '下載備份'}).waitFor();
  await page.keyboard.press('Escape');
  assert(await shelf.evaluate(element => document.activeElement === element && !element.closest('[inert]')));

  await page.goto(base + 'books/habit-of-leaving/index.html');
  const follow = page.getByRole('button', {name: '追蹤 / RSS《習慣離開》'});
  await follow.click();
  await page.getByRole('dialog').getByRole('button', {name: 'RSS 訂閱', exact: true}).click();
  await page.getByRole('dialog', {name: '訂閱《習慣離開》'}).waitFor();
  await page.keyboard.press('Escape');
  assert(await follow.evaluate(element => document.activeElement === element));
  const share = page.getByRole('button', {name: '分享書卡'});
  await share.click();
  const enlarge = page.getByRole('button', {name: '放大預覽'});
  await enlarge.click();
  await page.getByRole('dialog', {name: '放大書卡'}).waitFor();
  assert.equal(await legacy.count(), 2);
  await page.keyboard.press('Escape');
  assert(await enlarge.evaluate(element => document.activeElement === element));
  await page.keyboard.press('Escape');
  assert(await share.evaluate(element => document.activeElement === element));
  assert.equal(await page.locator('.library-modal-backdrop').count(), 0);
  await context.close();
}

async function run() {
  const server = http.createServer(serve);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + prefix;
  let browser;
  try {
    browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
    const phone = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2});
    const direct = await phone.newPage();
    await direct.goto(base);
    const updateLink = direct.locator('#latest-updates .latest-link');
    const directRead = await updateLink.evaluate(element => {
      const [, slug, chapter] = new URL(element.href).pathname.match(/\/books\/([^/]+)\/([^/]+)/);
      const book = JSON.parse(document.getElementById('nightpages-library').textContent)[slug];
      const [first] = book.chapters;
      return {slug, chapter, first, title: book.title};
    });
    await updateLink.tap();
    await direct.locator('.reader-body').waitFor();
    await direct.mouse.move(200, 400);
    await direct.mouse.wheel(0, 100000);
    await direct.waitForFunction(({slug, chapter}) => {
      const key = 'night_pages_read_v1:';
      return JSON.parse(localStorage.getItem(key + slug + ':' + chapter))?.read === true &&
        JSON.parse(localStorage.getItem(key + 'last:' + slug))?.chapter === chapter;
    }, directRead);
    assert.equal(await direct.locator('.reading-state-status').textContent(), '已讀');
    await direct.goto(base);
    const catchup = direct.locator('.home-resume-link');
    assert.equal(await catchup.getAttribute('aria-label'), '補讀《' + directRead.title + '》，' + directRead.first[1]);
    assert.equal(await catchup.getAttribute('href'), base + 'books/' + directRead.slug + '/' + directRead.first[0] + '/index.html?start=1');
    assert.equal(await direct.locator('#last-read-hero .library-home-return').getAttribute('href'), base + 'books/' + directRead.slug + '/' + directRead.chapter + '/index.html?resume=1');
    await screenshot(direct, 'library-catchup-mobile');
    await phone.close();

    const context = await browser.newContext({viewport: {width: 320, height: 740}});
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await context.addInitScript(() => {
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        if (this.canvas.classList.contains('library-card-preview') && (args[0] === 68 || args[0] === 74)) window.cardText?.push(text);
        return fillText.call(this, text, ...args);
      };
      const drawImage = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
        if (image instanceof HTMLImageElement && image.naturalWidth === 560 && image.naturalHeight === 184) window.cardMasthead = image.src;
        return drawImage.call(this, image, ...args);
      };
      Object.defineProperty(navigator, 'share', {value: data => {
        window.lastShared = {
          url: data.url, title: data.title, text: data.text,
          file: data.files?.[0] ? [data.files[0].name, data.files[0].type] : null
        };
        return Promise.resolve();
      }});
      Object.defineProperty(navigator, 'canShare', {value: data => Boolean(data.files?.[0])});
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    const shelf = page.getByRole('button', {name: '我的書單'});
    await shelf.focus();
    await page.keyboard.press('Enter');
    await page.getByText('有閱讀進度的作品會在這裏出現', {exact: false}).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'library-dialog-heading');
    await page.keyboard.press('Escape');
    assert(await shelf.evaluate(element => element === document.activeElement));

    await page.locator('.catalog-item[data-book="going-home"] .library-wanted').click();
    await page.goto(base + 'books/habit-of-leaving/index.html');
    await page.setViewportSize({width: 390, height: 820});
    const tools = page.locator('.book-reading-action .library-book-tools');
    await tools.scrollIntoViewIfNeeded();
    assert(await tools.locator('button').evaluateAll(controls => controls.every(control =>
      control.scrollWidth <= control.clientWidth && getComputedStyle(control).whiteSpace === 'nowrap')));
    assert.equal(await tools.getByRole('button').count(), 3);
    await tools.getByRole('button', {name: '追蹤 / RSS《習慣離開》'}).click();
    await page.getByRole('dialog').getByRole('button', {name: 'RSS 訂閱', exact: true}).click();
    await page.getByRole('dialog').getByRole('heading', {name: '訂閱《習慣離開》'}).waitFor();
    await page.keyboard.press('Escape');
    await screenshot(page, 'library-book-tools-390');
    await page.setViewportSize({width: 320, height: 740});
    await page.locator('.book-reading-action .library-wanted').click();
    await page.goto(base);
    await shelf.click();
    assert.equal(await page.getByRole('button', {name: '想讀', exact: true}).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.library-item').count(), 2);
    await screenshot(page, 'library-wanted-320');
    await page.getByRole('button', {name: '移出想讀《各自回家》'}).click();
    assert.equal(await page.locator('.library-item').count(), 1);
    await page.keyboard.press('Escape');
    const oldPosition = await position(page, base, 'going-home');
    await position(page, base, 'habit-of-leaving');
    await page.goto(base);
    await shelf.click();
    assert.equal(await page.locator('.library-item').count(), 2);
    assert.equal(await page.locator('.library-item').first().locator('a').first().innerText(), '習慣離開');
    await screenshot(page, 'library-progress-320');
    const resume = page.getByRole('dialog').getByRole('link', {name: /^繼續閱讀《各自回家》，.+/});
    await resume.click();
    assert(page.url().endsWith('?resume=1'));
    await page.waitForFunction(hash => window.NightPagesProgress?.captureLive().locator?.hash === hash, oldPosition.hash);
    await page.locator('.share-row .library-share-trigger').click();
    const download = page.getByRole('link', {name: '下載書卡 PNG'});
    await download.waitFor();
    assert.match(await page.evaluate(() => window.cardMasthead), /\/assets\/masthead\.webp$/);
    const file = page.waitForEvent('download');
    await download.click();
    const png = await fs.readFile(await (await file).path());
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 1500);
    if (screenshots) await fs.writeFile(path.join(screenshots, 'library-sample-card.png'), png);
    const publicURL = new URL('books/going-home/index.html', publicBase).href;
    await checkQr(page, png, publicURL);
    const portrait = page.getByRole('button', {name: '直式 4:5', exact: true});
    const landscape = page.getByRole('button', {name: '橫式', exact: true});
    assert.equal(await portrait.getAttribute('aria-pressed'), 'true');
    const preview = page.locator('.library-card-preview');
    const portraitBox = await preview.boundingBox();
    assert.equal(Math.round(portraitBox.width), 240);
    assert.equal(Math.round(portraitBox.height), 300);
    const copyRecommendation = page.getByRole('button', {name: '複製推薦與連結', exact: true});
    assert(await copyRecommendation.isVisible());
    await page.getByText('作品連結選項', {exact: true}).click();
    await page.getByRole('button', {name: '複製作品連結'}).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), publicURL);
    await page.getByRole('dialog').getByRole('button', {name: '分享書卡'}).click();
    assert.deepEqual(await page.evaluate(() => window.lastShared), {
      url: publicURL, title: '《各自回家》｜夜行紙頁', file: ['going-home-nightpages-portrait.png', 'image/png'],
      text: await page.evaluate(() => '推薦你讀《各自回家》。' + JSON.parse(document.getElementById('nightpages-library').textContent)['going-home'].blurb)
    });
    await page.getByRole('button', {name: '分享作品連結'}).click();
    assert.equal(await page.evaluate(() => window.lastShared.file), null);
    await copyRecommendation.click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^推薦你讀《各自回家》。/);
    const editor = page.getByRole('textbox', {name: '你的推薦話語（選填）'});
    assert.equal(await editor.inputValue(), '');
    const emoji = '👩🏽‍💻';
    const personalized = '讀到最後一頁又回去看開頭。' + emoji;
    await page.evaluate(() => { window.cardText = []; });
    await editor.fill('這句讀起來像下雨時的一場慢慢的談話。過了幾天，我又翻回開頭。');
    const wrapped = await page.evaluate(() => window.cardText);
    assert(wrapped.every(line => !/^[，。！？：；、]/.test(line)));
    await editor.fill(emoji.repeat(65));
    assert.equal(await editor.inputValue(), emoji.repeat(64));
    for (const text of ['小說閱讀夜色微光'.repeat(8), ('小說 WWW' + emoji).repeat(12)]) {
      await page.evaluate(() => { window.cardText = []; });
      await editor.fill(text);
      const drawn = await page.evaluate(() => window.cardText);
      assert.equal(drawn.join('').replace(/\s/g, ''), (await editor.inputValue()).replace(/\s/g, ''));
      assert.equal(drawn.length, 5);
      if (text === '小說閱讀夜色微光'.repeat(8)) assert(drawn.every(line => [...line].length <= 15));
    }
    const chosenText = await editor.inputValue();
    await page.evaluate(() => { window.cardText = []; });
    await landscape.click();
    assert.equal(await landscape.getAttribute('aria-pressed'), 'true');
    assert.equal(await editor.inputValue(), chosenText);
    assert.equal((await page.evaluate(() => window.cardText)).join('').replace(/\s/g, ''), chosenText.replace(/\s/g, ''));
    const landscapeFile = page.waitForEvent('download');
    await download.click();
    const landscapeResult = await landscapeFile;
    assert(landscapeResult.suggestedFilename().endsWith('-landscape.png'));
    const landscapePng = await fs.readFile(await landscapeResult.path());
    assert.equal(landscapePng.readUInt32BE(16), 1200);
    assert.equal(landscapePng.readUInt32BE(20), 630);
    await checkQr(page, landscapePng, publicURL);
    if (screenshots) await fs.writeFile(path.join(screenshots, 'library-landscape-card.png'), landscapePng);
    await screenshot(page, 'library-landscape-320');
    await portrait.click();
    const enlarge = page.getByRole('button', {name: '放大預覽'});
    await enlarge.focus();
    await page.keyboard.press('Enter');
    const enlarged = page.getByRole('dialog', {name: '放大書卡'});
    await enlarged.getByRole('img').waitFor();
    assert(await enlarged.locator('.library-zoom-viewport').evaluate(element => element.scrollWidth > element.clientWidth));
    await screenshot(page, 'library-enlarged-320');
    await enlarged.getByRole('button', {name: '縮至視窗'}).click();
    assert(await enlarged.locator('.library-zoom-viewport').evaluate(element => element.scrollWidth === element.clientWidth));
    await page.keyboard.press('Escape');
    assert(await enlarge.evaluate(element => document.activeElement === element));
    await editor.fill(personalized);
    await copyRecommendation.click();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'), '推薦你讀《各自回家》。' + personalized + '\n' + publicURL);
    await download.waitFor();
    const updated = page.waitForEvent('download');
    await download.click();
    const changedPng = await fs.readFile(await (await updated).path());
    assert.notDeepEqual(changedPng, png);
    await checkQr(page, changedPng, publicURL);
    await page.getByRole('dialog').getByRole('button', {name: '分享書卡'}).click();
    assert.equal(await page.evaluate(() => window.lastShared.text), '推薦你讀《各自回家》。' + personalized);
    await page.getByRole('button', {name: '清空', exact: true}).click();
    assert.equal(await editor.inputValue(), '');
    await copyRecommendation.click();
    assert(!((await page.evaluate(() => navigator.clipboard.readText())).includes(personalized)));
    await screenshot(page, 'library-share-320');
    assert(await page.locator('.library-dialog').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth));
    await page.setViewportSize({width: 1100, height: 820});
    await screenshot(page, 'library-share-1100');
    await editor.fill(personalized);
    await page.keyboard.press('Escape');
    await page.locator('.share-row .library-share-trigger').click();
    assert.equal(await editor.inputValue(), '');
    await page.keyboard.press('Escape');

    await page.setViewportSize({width: 280, height: 680});
    await page.goto(base);
    await libraryReady(page);
    const long = await page.evaluate(() => {
      const books = Object.entries(JSON.parse(document.getElementById('nightpages-library').textContent));
      const [slug, book] = books.sort((a, b) => b[1].chapters.length - a[1].chapters.length)[0];
      const [last, next] = book.chapters.slice(-2);
      const prefix = 'night_pages_read_v1:' + slug + ':';
      const missed = book.chapters[1];
      for (const [chapter] of book.chapters.slice(0, -1)) {
        if (chapter !== missed[0]) localStorage.setItem(prefix + chapter, JSON.stringify({read: true}));
      }
      localStorage.setItem(prefix + next[0], JSON.stringify({read: true, position: .7}));
      localStorage.setItem('night_pages_read_v1:last:' + slug, JSON.stringify({chapter: next[0], updatedAt: Date.now()}));
      return {slug, book, last, next, missed};
    });
    assert(long.book.chapters.length > 20);
    await page.evaluate(() => window.NightPagesLibrary.refreshReading());
    const serialCardResume = page.locator('.catalog-item[data-book="' + long.slug + '"] .continue-reading');
    const missedURL = base + 'books/' + long.slug + '/' + long.missed[0] + '/index.html?start=1';
    assert.equal(await page.locator('.home-resume-link').getAttribute('href'), missedURL);
    assert.equal(await page.locator('.home-resume-link').getAttribute('aria-label'), '補讀《' + long.book.title + '》，' + long.missed[1]);
    assert.equal(await serialCardResume.getAttribute('href'), missedURL);
    await page.goto(base + 'books/' + long.slug + '/index.html');
    await libraryReady(page);
    assert.equal(await page.locator('.book-reading-link').getAttribute('href'), missedURL);
    assert.equal(await page.locator('.book-resume-note .library-home-return').getAttribute('href'), base + 'books/' + long.slug + '/' + long.next[0] + '/index.html?resume=1');
    await page.goto(base);
    await libraryReady(page);
    await page.evaluate(({slug, next, last}) => {
      localStorage.removeItem('night_pages_read_v1:' + slug + ':' + next[0]);
      localStorage.setItem('night_pages_read_v1:last:' + slug, JSON.stringify({chapter: last[0], updatedAt: Date.now()}));
      window.NightPagesLibrary.refreshReading();
    }, long);
    assert.equal(await page.locator('.home-resume-link').getAttribute('href'), base + 'books/' + long.slug + '/' + long.next[0] + '/index.html?start=1');
    assert.equal(await page.locator('#last-read-hero .library-home-return').getAttribute('href'), base + 'books/' + long.slug + '/' + long.last[0] + '/index.html?resume=1');
    await shelf.click();
    const item = page.getByRole('listitem').filter({has: page.getByRole('link', {name: long.book.title, exact: true})});
    await item.getByText('已讀 ' + (long.book.chapters.length - 2) + '／' + long.book.chapters.length + ' ' + long.book.unit).waitFor();
    assert.equal(await item.locator('.library-item-detail').getAttribute('title'), '上次讀到 ' + long.last[1]);
    assert.equal(await item.locator('a[href*="resume=1"]').count(), 1);
    const next = item.getByRole('link', {name: '讀下一章《' + long.book.title + '》，' + long.next[1]});
    assert.equal(await next.getAttribute('href'), base + 'books/' + long.slug + '/' + long.next[0] + '/index.html?start=1');
    assert(await page.locator('.library-dialog').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth));
    await screenshot(page, 'library-updated-280');
    await next.click();
    assert(page.url().endsWith('?start=1'));
    await page.goto(base);
    await libraryReady(page);
    await page.evaluate(({slug, next}) => {
      localStorage.setItem('night_pages_read_v1:' + slug + ':' + next[0], JSON.stringify({position: .25}));
      window.NightPagesLibrary.refreshReading();
    }, long);
    assert.equal(await page.locator('.home-resume-link').getAttribute('href'), base + 'books/' + long.slug + '/' + long.next[0] + '/index.html?resume=1');
    await page.setViewportSize({width: 320, height: 740});

    await page.goto(base);
    const serial = 'habit-of-leaving';
    const serialBook = page.locator('.catalog-item[data-book="' + serial + '"]');
    const homepageShare = serialBook.getByRole('button', {name: '分享《習慣離開》書卡'});
    await homepageShare.click();
    await page.getByRole('dialog', {name: '分享書卡'}).waitFor();
    await page.keyboard.press('Escape');
    assert(await homepageShare.evaluate(element => document.activeElement === element));
    const openOptions = async () => {
      const details = serialBook.locator('.catalog-options');
      if (await details.count() && !await details.evaluate(element => element.open)) await details.locator('summary').click();
    };
    await openOptions();
    await serialBook.getByRole('button', {name: '追蹤連載《習慣離開》'}).click();
    await page.getByRole('status').getByText('沒有推播。', {exact: false}).first().waitFor({state: 'attached'});
    assert.equal(await page.locator('dialog.library-dialog[open]').count(), 0);
    const update = await page.evaluate(slug => {
      const key = 'night_pages_followed_v1';
      const old = JSON.parse(localStorage.getItem(key));
      const newSlug = old[slug].pop();
      localStorage.setItem(key, JSON.stringify(old));
      const updatedAt = Date.now();
      localStorage.setItem('night_pages_read_v1:' + slug + ':' + newSlug, JSON.stringify({position: .25, fraction: .31, updatedAt}));
      localStorage.setItem('night_pages_read_v1:last:' + slug, JSON.stringify({chapter: newSlug, updatedAt}));
      return newSlug;
    }, serial);
    await page.reload();
    await libraryReady(page);
    const updateHref = base + 'books/' + serial + '/' + update + '/index.html?resume=1';
    assert.equal(await page.getByRole('link', {name: /^接續新章《習慣離開》，/}).first().getAttribute('href'), updateHref);
    const {progress, total} = await page.evaluate(slug => ({progress: window.NightPagesLibrary.readingNext(slug),
      total: JSON.parse(document.getElementById('nightpages-library').textContent)[slug].chapters.length}), serial);
    assert.deepEqual([progress.chapter, progress.resume, progress.fraction, progress.chapterNumber, progress.lastChapterNumber],
      [update, true, .31, total, total]);
    await openOptions();
    await serialBook.getByRole('button', {name: '新章 1《習慣離開》'}).click();
    const followDialog = page.getByRole('dialog');
    assert.equal(await followDialog.getByRole('link', {name: /^接續新章/}).getAttribute('href'), updateHref);
    assert.equal(await followDialog.locator('.library-follow-chapter').textContent(), progress.title);
    await followDialog.getByRole('button', {name: 'RSS 訂閱', exact: true}).waitFor();
    await followDialog.getByText('加到我的行事曆', {exact: true}).click();
    const calendarAction = followDialog.getByRole('button', {name: '下載行事曆提醒'});
    await calendarAction.click();
    await followDialog.getByText('請輸入有效的日期和時間。', {exact: true}).waitFor();
    await followDialog.getByLabel('回訪日期').fill('2030-04-17');
    await followDialog.getByLabel('當地時間').fill('20:30');
    const calendarDownload = page.waitForEvent('download');
    await calendarAction.click();
    const reminder = await calendarDownload;
    assert(reminder.suggestedFilename().endsWith('.ics'));
    const calendar = await fs.readFile(await reminder.path(), 'utf8');
    assert(calendar.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
    const unfolded = calendar.replace(/\r\n /g, '');
    assert.match(unfolded, /\r\nDTSTART:20300417T203000\r\n/);
    assert.match(unfolded, /\r\nSUMMARY:回到夜行紙頁讀《習慣離開》\r\n/);
    assert(unfolded.includes('\r\nURL:' + new URL('books/habit-of-leaving/index.html', publicBase).href + '\r\n'));
    assert.match(unfolded, /\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\n/);
    await page.keyboard.press('Escape');
    await shelf.click();
    await page.getByRole('button', {name: '追蹤', exact: true}).click();
    assert.equal(await page.getByRole('dialog').getByRole('link', {name: /^接續新章/}).getAttribute('href'), updateHref);
    assert.equal(await page.getByRole('dialog').locator('.library-follow-chapter').textContent(), progress.title);
    await screenshot(page, 'library-follow-320');
    await page.getByRole('dialog').getByRole('link', {name: /^接續新章/}).click();
    const latestFollow = page.locator('.library-reader-follow [data-library-follow]');
    await latestFollow.getByText('新章 1', {exact: true}).waitFor();
    const readerProgress = page.locator('.reader-tools .reading-state summary');
    const chapterClear = page.getByRole('button', {name: '清除本書閱讀進度'});
    assert.equal(await page.locator('[data-action="toggle-read"]').isVisible(), false);
    assert.equal(await chapterClear.isVisible(), false);
    await readerProgress.click();
    await page.locator('[data-action="toggle-read"]').click();
    await latestFollow.getByText('已追蹤', {exact: true}).waitFor();
    assert.equal(await page.locator('.reading-state-status').textContent(), '已讀');
    await chapterClear.click();
    await page.getByRole('button', {name: '取消', exact: true}).click();
    assert.equal(await page.locator('.reading-state-status').textContent(), '已讀');
    await page.goto(base);
    await openOptions();
    await serialBook.getByRole('button', {name: '已追蹤《習慣離開》'}).waitFor();
    await shelf.click();
    await page.getByRole('button', {name: '追蹤', exact: true}).click();
    await page.getByRole('button', {name: '取消追蹤《習慣離開》'}).click();
    await page.getByText('在書架或作品頁追蹤連載', {exact: false}).waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(slug => {
      const books = JSON.parse(document.getElementById('nightpages-library').textContent);
      for (const finished of [slug, 'going-home']) {
        for (const [chapter] of books[finished].chapters) {
          localStorage.setItem('night_pages_read_v1:' + finished + ':' + chapter, JSON.stringify({read: true}));
        }
      }
    }, serial);
    await page.reload();
    await libraryReady(page);
    const waiting = page.locator('.library-home-wait');
    assert.equal(await waiting.count(), 0);
    await page.evaluate(slug => {
      const book = JSON.parse(document.getElementById('nightpages-library').textContent)[slug];
      for (const [chapter] of book.chapters) {
        localStorage.setItem('night_pages_read_v1:' + slug + ':' + chapter, JSON.stringify({read: true}));
      }
      window.NightPagesLibrary.refreshReading();
    }, long.slug);
    await waiting.getByText('目前篇章已讀完', {exact: true}).waitFor();
    await serialBook.getByText('已追平', {exact: true}).waitFor();
    await serialBook.getByRole('button', {name: '移出想讀《習慣離開》'}).waitFor();
    await shelf.click();
    await page.getByRole('button', {name: '想讀', exact: true}).click();
    await page.getByRole('dialog').getByText('已追平', {exact: true}).waitFor();
    await screenshot(page, 'library-wanted-finished-320');
    await page.getByRole('dialog').getByRole('button', {name: '移出想讀《習慣離開》'}).click();
    await page.getByRole('button', {name: '閱讀紀錄'}).click();
    await page.getByRole('dialog').getByRole('link', {name: /^回到上次位置《習慣離開》，/}).waitFor();
    await page.keyboard.press('Escape');
    await waiting.getByRole('button', {name: '追蹤 / RSS《習慣離開》'}).click();
    await page.getByRole('dialog').getByRole('button', {name: '追蹤連載《習慣離開》'}).click();
    await page.keyboard.press('Escape');
    await waiting.getByText('目前篇章已讀完 · 已追蹤', {exact: true}).waitFor();
    await screenshot(page, 'library-wait-320');
    await libraryReady(page);
    await page.evaluate(slug => {
      const books = JSON.parse(document.getElementById('nightpages-library').textContent);
      const [latest] = books[slug].chapters.at(-1);
      const key = 'night_pages_followed_v1';
      const following = JSON.parse(localStorage.getItem(key));
      following[slug].pop();
      localStorage.setItem(key, JSON.stringify(following));
      localStorage.removeItem('night_pages_read_v1:' + slug + ':' + latest);
      const [previous] = books[slug].chapters.at(-2);
      localStorage.setItem('night_pages_read_v1:last:' + slug, JSON.stringify({chapter: previous, updatedAt: Date.now()}));
      window.NightPagesLibrary.refreshReading();
    }, serial);
    await page.getByRole('link', {name: /^讀新章《習慣離開》，.+/}).first().waitFor();
    await libraryReady(page);
    await page.evaluate(slug => {
      const books = JSON.parse(document.getElementById('nightpages-library').textContent);
      const [latest] = books[slug].chapters.at(-1);
      localStorage.setItem('night_pages_read_v1:' + slug + ':' + latest, JSON.stringify({read: true}));
      localStorage.removeItem('night_pages_followed_v1');
      window.NightPagesLibrary.refreshReading();
    }, serial);
    await shelf.click();
    await page.getByRole('button', {name: '在讀', exact: true}).click();
    assert.equal(await page.locator('.library-item').count(), 0);
    await page.getByRole('button', {name: '閱讀紀錄'}).click();
    await page.getByRole('heading', {name: '追平連載'}).waitFor();
    await page.getByRole('heading', {name: '已讀完目前收錄篇章'}).waitFor();
    await screenshot(page, 'library-history-320');
    await page.getByRole('dialog').getByRole('button', {name: 'RSS 訂閱', exact: true}).click();
    await page.getByRole('dialog').getByText('正式發布後才可加入站外 RSS 閱讀器', {exact: false}).waitFor();
    await page.getByRole('button', {name: '複製 RSS 網址'}).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), new URL('feeds/habit-of-leaving.xml', publicBase).href);
    const rss = await page.evaluate(async () => {
      const xml = await (await fetch('feeds/habit-of-leaving.xml')).text();
      const feed = new DOMParser().parseFromString(xml, 'application/xml');
      const items = Array.from(feed.querySelectorAll('item'));
      return {version: feed.documentElement.getAttribute('version'), items: items.map(item => ({
        guid: item.querySelector('guid').textContent,
        isPermaLink: item.querySelector('guid').getAttribute('isPermaLink'),
        link: item.querySelector('link').textContent,
        title: item.querySelector('title').textContent
      }))};
    });
    assert.equal(rss.version, '2.0');
    assert(rss.items.length >= 20);
    assert.equal(new Set(rss.items.map(item => item.guid)).size, rss.items.length);
    const serialBase = new URL('books/habit-of-leaving/', publicBase).href;
    assert(rss.items.every(item => item.isPermaLink === 'false' &&
      /^urn:uuid:[0-9a-f-]{36}$/.test(item.guid) &&
      item.link.startsWith(serialBase) && /^[\w-]+\/index\.html$/.test(item.link.slice(serialBase.length))));
    await page.keyboard.press('Escape');

    await page.goto(base + 'books/who-resonates-sequel-adult/index.html');
    assert.equal(await page.locator('.library-share-trigger,.library-wanted').count(), 0);
    const adult = await page.evaluate(() => JSON.parse(document.getElementById('nightpages-library').textContent));
    assert.deepEqual(adult, {});
    assert.equal(await page.locator('meta[property="og:title"]').count(), 0);
    await page.locator('[data-action="confirm-age"]').click();
    assert.equal(await page.locator('.library-share-trigger,.library-wanted').count(), 0);
    const secretKey = 'night_pages_read_v1:last:who-resonates-sequel-adult';
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({chapter: 'chapter-001', updatedAt: 2})), secretKey);
    await page.locator('[data-action="hide-age"]:visible').first().click();
    await page.getByRole('button', {name: '保留進度並隱藏'}).waitFor();
    await page.keyboard.press('Escape');
    assert(await page.evaluate(key => localStorage.getItem(key), secretKey));
    await page.locator('[data-action="hide-age"]:visible').first().click();
    await page.getByRole('button', {name: '清除進度並隱藏'}).click();
    await page.locator('[data-action="confirm-age"]').waitFor();
    assert.equal(await page.evaluate(key => localStorage.getItem(key), secretKey), null);

    await page.goto(base + 'books/going-home/index.html');
    assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), publicURL);
    const scene = await page.evaluate(() => JSON.parse(document.getElementById('nightpages-library').textContent)['going-home'].scene);
    const imageURL = await page.locator('meta[property="og:image"]').getAttribute('content');
    if (scene) assert.equal(imageURL, new URL('assets/vignettes/going-home.webp', publicBase).href);
    else assert(imageURL?.endsWith('going-home.webp'));
    await page.locator('.book-reading-link').click();
    const chapterCanonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), chapterCanonical);
    assert(chapterCanonical.startsWith(publicURL.replace('index.html', '')));
    await page.goto(base + 'books/going-home/index.html');
    const localProgress = await page.evaluate(() => localStorage.getItem('night_pages_read_v1:last:going-home'));
    assert(localProgress);
    await page.getByRole('button', {name: '清除本書閱讀進度'}).click();
    await page.getByRole('button', {name: '取消', exact: true}).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('night_pages_read_v1:last:going-home')), localProgress);
    await page.getByRole('button', {name: '清除本書閱讀進度'}).click();
    await page.getByRole('button', {name: '確認清除進度'}).click();
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key => /^night_pages_read_v1:(last:going-home$|going-home:)/.test(key)).length), 0);
    assert(await page.evaluate(() => localStorage.getItem('night_pages_read_v1:last:habit-of-leaving')));
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.locator('[data-action="offline-save"]').click();
    await page.waitForFunction(() => document.querySelector('.offline-status')?.textContent.includes('已儲存整本'));
    await context.setOffline(true);
    await page.reload();
    await page.locator('.book-reading-action .library-share-trigger').click();
    await download.waitFor();
    const offlineFile = page.waitForEvent('download');
    await download.click();
    await checkQr(page, await fs.readFile(await (await offlineFile).path()), publicURL);
    await page.keyboard.press('Escape');
    await context.setOffline(false);

    await page.goto(pathToFileURL(path.join(project, 'preview-release.html')).href + '#/books/going-home/');
    await page.locator('.book-reading-action .library-share-trigger').click();
    await download.waitFor();
    assert.match(await download.getAttribute('href'), /^blob:/);
    assert.match(await page.evaluate(() => window.cardMasthead), /^data:image\/webp/);
    assert.deepEqual(errors, []);
    await context.close();

    const volatile = await browser.newContext();
    await volatile.addInitScript(() => {
      localStorage.setItem('night_pages_wanted_v1', JSON.stringify(['habit-of-leaving']));
      Storage.prototype.setItem = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
    });
    const privatePage = await volatile.newPage();
    await privatePage.goto(base);
    await privatePage.locator('.catalog-item[data-book="going-home"] .library-wanted').click();
    await privatePage.getByRole('button', {name: '我的書單'}).click();
    await privatePage.getByRole('button', {name: '想讀', exact: true}).click();
    assert.equal(await privatePage.locator('.library-item').count(), 2);
    assert(await privatePage.getByRole('dialog').getByText('本機儲存不可用於寫入。', {exact: false}).isVisible());
    await privatePage.goto(base + 'books/who-resonates-continuation/chapter-006/index.html');
    const chapterTail = privatePage.locator('.reader-colophon');
    const nextChapter = chapterTail.locator('a[href$="/chapter-007/index.html"]');
    assert.equal(await nextChapter.count(), 1);
    assert.match(await nextChapter.textContent(), /下一章.+下班的一桌/);
    const discussionLinks = chapterTail.locator('.discussion-link:visible');
    assert.equal(await discussionLinks.count(), 0);
    await chapterTail.locator('.discussion-section summary').click();
    assert.equal(await discussionLinks.count(), 4);
    const progressToggle = privatePage.locator('.reader-tools .reading-state summary');
    const readToggle = privatePage.locator('[data-action="toggle-read"]');
    const failed = privatePage.locator('.reader-progress-warning');
    const summaryStatus = privatePage.locator('.reading-state-status');
    await progressToggle.click();
    await readToggle.click();
    await progressToggle.click();
    assert.equal(await readToggle.isVisible(), false);
    assert.equal(await summaryStatus.textContent(), '儲存失敗');
    assert(await failed.isVisible());
    await progressToggle.click();
    await privatePage.getByRole('button', {name: '清除本書閱讀進度'}).click();
    await privatePage.getByRole('button', {name: '確認清除進度'}).click();
    assert.equal(await summaryStatus.textContent(), '尚未儲存');
    assert.equal(await failed.isVisible(), false);
    await volatile.close();

    const unavailable = await browser.newContext();
    await unavailable.addInitScript(() => {
      Storage.prototype.getItem = Storage.prototype.setItem = () => {
        throw new DOMException('Storage disabled', 'SecurityError');
      };
    });
    const unavailablePage = await unavailable.newPage();
    await unavailablePage.goto(base);
    await unavailablePage.getByRole('button', {name: '我的書單'}).click();
    await unavailablePage.getByRole('dialog').getByText('無法讀取本機書單。', {exact: false}).waitFor();
    await unavailablePage.keyboard.press('Escape');
    await unavailablePage.locator('.catalog-item[data-book="going-home"] .library-wanted').click();
    await unavailablePage.getByRole('button', {name: '我的書單'}).click();
    await unavailablePage.getByRole('button', {name: '想讀', exact: true}).click();
    assert.equal(await unavailablePage.locator('.library-item').count(), 1);
    await unavailable.close();
    await checkReadBlockedChoices(browser, base);
    await checkDamagedChoices(browser, base);
    await checkBackup(browser, base);
    await checkOfflineAgePrivacy(browser, base);
    await checkLegacyDialogs(browser, base);
  } finally {
    await browser?.close();
    server.close();
  }
}

run().then(() => console.log('Library, next chapter, original position, finished history, follows, sharing metadata, PNG, 18+ exclusion, offline, single file and storage fallback passed.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
