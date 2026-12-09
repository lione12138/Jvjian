const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function loadChromium() {
  for (const name of [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean)) {
    try { return require(name).chromium; }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
}

const chromium = loadChromium();
const browserTest = {skip: !chromium && 'Install Playwright and Chromium to run the extension test'};

async function openExtensionProfile(t) {
  const root = path.resolve(__dirname, '..');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jujian-progress-'));
  let context;
  t.after(async () => {
    await context?.close();
    assert.ok(path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(profile, {recursive: true, force: true});
  });
  return async () => {
    await context?.close();
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
      viewport: {width: 1400, height: 760},
      args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
    });
    return context;
  };
}

test('the installed extension updates native progress across its isolated and main worlds', browserTest, async t => {
  const launch = await openExtensionProfile(t);
  const context = await launch();
  const fixture = await fs.readFile(path.join(__dirname, 'fixtures/long-page.html'), 'utf8');
  const nativeReader = `<script>
    const root = document.querySelector('.wr_horizontalReader');
    const objects = () => Array.from({length: capacity}, (_, index) => ({
      rect: {y: index * 28, h: 28}, text: '段落 ' + (first + index),
      getOffset() { return (first + index) * 10; },
      isTextOrCanvasType() { return true; },
    }));
    window.originalProgress = function() {
      return window.progressLoading ? null : {offset: first * 10, content: '段落 ' + first, progress: 0};
    };
    root.__vue__ = {
      $options: {name: 'HorizontalReader'},
      $refs: {renderTargetContainer: document.querySelector('.renderTargetContainer')},
      bookId: 'fixture-book',
      $store: {state: {reader: {
        bookId: 'fixture-book', infoId: 'jujian-local-progress-test',
        progress: {bookId: 'fixture-book', book: {progress: '46', readingTime: 3672}},
      }}},
      isSinglePage: true, currentChapterUid: 1, leftRenderPageIdx: 0,
      currentChapter: {chapterUid: 1, wordCount: 10000},
      chapterInfos: [{wordCount: 10000}],
      getCurrentChapterPages() { return [{chapterUid: 1, pageIdx: 0, contents: objects()}]; },
      computePrevChaptersWordCount() { return 0; },
      computeProgressData: window.originalProgress,
    };
  </script>`;
  // Serve the local fixture at the manifest's matching origin. No WeRead traffic is sent.
  await context.route('https://weread.qq.com/**', route => route.fulfill({
    contentType: 'text/html', body: fixture + nativeReader + `<style>
      .readerChapterContent_container {background:#262628}
      .wr_whiteTheme .readerChapterContent_container {background:#f4f5f7}
    </style>`,
  }));
  const page = await context.newPage();
  await page.goto('https://weread.qq.com/web/reader/jujian-local-progress-test');
  const controls = page.locator('#jujian-native-reader');
  await controls.locator('#fab').waitFor();
  const connected = () => page.waitForFunction(() =>
    document.querySelector('.wr_horizontalReader').__vue__.computeProgressData !== window.originalProgress);
  await connected();
  const progress = () => page.evaluate(() => document.querySelector('.wr_horizontalReader').__vue__.computeProgressData());
  const atTop = await progress();
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 1100);
  await page.waitForFunction(() => scrollY > 900);
  assert.ok((await progress()).offset > atTop.offset, 'real scrolling must advance the native progress payload');

  await controls.locator('#fab').click();
  await controls.locator('#enable').click();
  await page.waitForFunction(() =>
    document.querySelector('.wr_horizontalReader').__vue__.computeProgressData === window.originalProgress);
  assert.equal((await progress()).offset, 10);
  await controls.locator('#enable').click();
  await connected();
  await controls.locator('#close').click();
  await page.getByRole('button', {name: '下一页'}).click();
  const nextPage = await progress();
  assert.ok(nextPage.offset > atTop.offset, 'native page turns must retain their new chapter position');

  const button = controls.locator('#fab');
  const panel = controls.locator('#panel');
  const background = () => button.evaluate(element => getComputedStyle(element).backgroundColor);
  assert.equal(await background(), 'rgb(38, 38, 40)');
  await page.evaluate(() => document.getElementById('app').classList.add('wr_whiteTheme'));
  await button.evaluate(element => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await background(), 'rgb(244, 245, 247)');
  assert.equal(await button.evaluate(element => getComputedStyle(element).color), 'rgb(0, 0, 0)');

  const initial = await button.boundingBox();
  const startX = initial.x + initial.width / 2;
  const startY = initial.y + initial.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(128, 96, {steps: 8});
  await page.mouse.up();
  const moved = await button.boundingBox();
  assert.ok(moved.x < 150 && moved.y < 100);
  assert.ok(await panel.isHidden(), 'dragging must preserve the closed settings panel');

  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).hostname;
  const stored = () => worker.evaluate(() => chrome.storage.local.get(['floatingPosition', 'floatingHidden', 'floatingTimeMode']));
  assert.ok((await stored()).floatingPosition, 'the drop should be persisted');
  await page.reload();
  await button.waitFor();
  const restored = await button.boundingBox();
  assert.ok(Math.abs(restored.x - moved.x) <= 1 && Math.abs(restored.y - moved.y) <= 1);

  await page.setViewportSize({width: 540, height: 480});
  await button.click();
  const smallPanel = await panel.boundingBox();
  assert.ok(smallPanel.x >= 0 && smallPanel.y >= 0 && smallPanel.x + smallPanel.width <= 540 && smallPanel.y + smallPanel.height <= 480);
  await panel.getByRole('button', {name: '隐藏', exact: true}).click();
  await button.waitFor({state: 'hidden'});
  assert.ok(await panel.isHidden());
  assert.equal((await stored()).floatingHidden, true);

  const toolbar = await context.newPage();
  await toolbar.goto(`chrome-extension://${extensionId}/src/popup.html`);
  await toolbar.locator('footer').getByRole('button', {name: '显示', exact: true}).click();
  await button.waitFor();
  assert.equal(await toolbar.locator('footer').getByRole('button', {name: '隐藏', exact: true}).count(), 1);
  await toolbar.getByText('悬浮按钮', {exact: true}).click();
  await toolbar.getByLabel('显示实时阅读统计').check();
  const timeMode = toolbar.getByLabel('阅读时长', {exact: true});
  assert.equal(await timeMode.inputValue(), 'session');
  await timeMode.selectOption('book');
  await toolbar.getByRole('button', {name: '恢复默认位置'}).click();
  assert.equal((await stored()).floatingPosition, null);
  assert.equal((await stored()).floatingTimeMode, 'book');
  await toolbar.close();
  await page.bringToFront();
  await page.waitForFunction(() => {
    const fab = document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab');
    return /^\d+% · 累计 1:01:12$/.test(fab?.textContent);
  });
  await page.evaluate(() => {
    const reader = document.querySelector('.wr_horizontalReader').__vue__;
    window.progressLoading = true;
    reader.$store.state.reader.progress.book.readingTime = 3723;
  });
  await page.waitForFunction(() => {
    const fab = document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab');
    return fab?.textContent === '46% · 累计 1:02:03';
  });
  await page.evaluate(() => { window.progressLoading = false; });
  await button.click();
  await panel.getByText('悬浮按钮', {exact: true}).click();
  await panel.getByLabel('阅读时长', {exact: true}).selectOption('session');
  await controls.locator('#close').click();
  await page.waitForFunction(() => {
    const fab = document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab');
    return /^\d+% · 00:(?:0[1-9]|[1-5]\d)$/.test(fab?.textContent);
  });
  const statsBeforeScroll = await button.textContent();
  await page.mouse.move(200, 180);
  await page.mouse.wheel(0, 900);
  await page.waitForFunction(before => {
    const fab = document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab');
    return parseFloat(fab?.textContent) > parseFloat(before);
  }, statsBeforeScroll);
  await button.click();
  await panel.getByLabel('显示实时阅读统计').uncheck();
  assert.equal(await button.textContent(), '句间 · 长页');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.jujianReadingProgress), undefined);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.jujianBookReadingSeconds), undefined);

  await worker.evaluate(() => {
    globalThis.gatewayRequests = [];
    globalThis.gatewayGranted = false;
    chrome.permissions.contains = async () => gatewayGranted;
    chrome.permissions.remove = async () => { gatewayGranted = false; return true; };
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      const authorizationMatches = options.headers.Authorization === 'Bearer wrk-local-fixture';
      gatewayRequests.push({url, body, authorizationMatches, credentials: options.credentials});
      const book = body.bookId === '827628'
        ? {progress: 98, readingTime: '7560', recordReadingTime: 0, ttsTime: 900}
        : {progress: 55, readingTime: 0, recordReadingTime: 789, ttsTime: 900};
      return Response.json({errcode: 0, data: {bookId: body.bookId, book}});
    };
  });
  await page.evaluate(() => {
    // Use a genuine reader route and no page state, as on unsupported Vue layouts.
    history.replaceState(null, '', '/web/reader/fa3322105ca0ecfa382cac6');
    delete window.__INITIAL_STATE__;
    document.querySelector('.wr_horizontalReader').__vue__ = null;
  });

  const newToolbar = await context.newPage();
  await newToolbar.goto(`chrome-extension://${extensionId}/src/popup.html`);
  await newToolbar.evaluate(() => {
    chrome.permissions.contains = async () => chrome.storage.local.get('gatewayGrantForTest').then(x => x.gatewayGrantForTest === true);
    chrome.permissions.request = async () => { await chrome.storage.local.set({gatewayGrantForTest: true}); return true; };
  });
  await newToolbar.getByText('连接微信读书', {exact: true}).click();
  await worker.evaluate(() => { globalThis.gatewayGranted = true; });
  await newToolbar.getByRole('button', {name: '允许访问微信读书接口'}).click();
  const keyField = newToolbar.getByLabel('微信读书 API Key', {exact: true});
  assert.equal(await keyField.getAttribute('type'), 'password');
  await keyField.fill('wrk-local-fixture');
  await newToolbar.getByRole('button', {name: '连接', exact: true}).click();
  await newToolbar.getByRole('button', {name: '断开连接', exact: true}).waitFor();
  assert.equal(await keyField.inputValue(), '');
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('wereadApiKey')).wereadApiKey), undefined);
  assert.equal(await worker.evaluate(() => gatewayRequests.length), 0, 'connecting only stores the key until statistics are enabled');

  await newToolbar.getByText('悬浮按钮', {exact: true}).click();
  await newToolbar.getByLabel('显示实时阅读统计').check();
  await newToolbar.getByLabel('阅读时长', {exact: true}).selectOption('book');
  await page.bringToFront();
  await page.waitForFunction(() => document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab')?.textContent === '98% · 累计 2:06:00');
  assert.deepEqual(await worker.evaluate(() => gatewayRequests), [{
    url: 'https://i.weread.qq.com/api/agent/gateway',
    body: {api_name: '/book/getprogress', bookId: '827628', skill_version: '1.0.6'},
    authorizationMatches: true,
    credentials: 'omit',
  }]);

  await page.evaluate(() => {
    history.replaceState(null, '', '/web/reader/b2632d7058c218b269e80c0');
    window.__INITIAL_STATE__ = {reader: {bookId: '573976', progress: {bookId: '573976', book: {readingTime: 5499}}}};
  });
  await page.waitForFunction(() => document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab')?.textContent === '55% · 累计 1:31:39');
  await page.evaluate(() => { delete window.__INITIAL_STATE__; });
  await page.waitForFunction(() => document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab')?.textContent === '55% · 累计 暂无数据');

  await newToolbar.getByRole('button', {name: '断开连接', exact: true}).click();
  await page.bringToFront();
  await page.waitForFunction(() => document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab')?.textContent === '— · 累计 未连接微信读书');
  assert.equal(await worker.evaluate(async () => Boolean((await chrome.storage.session.get('wereadApiKey')).wereadApiKey)), false);

  await worker.evaluate(() => {
    globalThis.gatewayGranted = true;
    globalThis.fetch = async () => new Response(null, {status: 401});
  });
  await keyField.fill('wrk-rejected-fixture');
  await newToolbar.locator('#weread-remember').check();
  await newToolbar.getByRole('button', {name: '连接', exact: true}).click();
  await page.bringToFront();
  await page.waitForFunction(() => document.getElementById('jujian-native-reader')?.shadowRoot.getElementById('fab')?.textContent === '— · 累计 请重新连接');
  assert.equal(await worker.evaluate(async () => Boolean((await chrome.storage.session.get('wereadApiKey')).wereadApiKey)), false);
  assert.equal(await newToolbar.evaluate(async () => {
    const reply = await chrome.runtime.sendMessage({type: 'jujian-weread-status'});
    return reply.status;
  }), 'invalid-key');
  const savedAfterRejection = await worker.evaluate(() => new Promise(resolve => {
    const opening = indexedDB.open('jujian-credentials', 1);
    opening.onsuccess = () => {
      const db = opening.result;
      const request = db.transaction('credentials').objectStore('credentials').get('wereadApiKey');
      request.onsuccess = () => { db.close(); resolve(Boolean(request.result)); };
    };
  }));
  assert.equal(savedAfterRejection, false);

  await worker.evaluate(() => {
    globalThis.feedbackFetches = [];
    globalThis.fetch = async (url, options) => {
      feedbackFetches.push({path: new URL(url).pathname, body: JSON.parse(options.body)});
      return new Response(null, {status: 204});
    };
  });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/+3kAAAAASUVORK5CYII=';
  const images = Array(2).fill({mimeType: 'image/png', base64: png});
  const result = await newToolbar.evaluate(images => chrome.runtime.sendMessage({
    type: 'submit-feedback', message: '', replyEmail: 'reader@example.com', images,
  }), images);
  assert.equal(result, 'sent');
  assert.deepEqual(await worker.evaluate(() => feedbackFetches), [{
    path: '/feedback/images', body: {message: '', replyEmail: 'reader@example.com', images},
  }]);
});

test('remembered credentials survive a browser restart and can be switched back to session-only', browserTest, async t => {
  const launch = await openExtensionProfile(t);
  async function openConnection() {
    const context = await launch();
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await worker.evaluate(() => {
      chrome.permissions.contains = async () => true;
      chrome.permissions.remove = async () => true;
      globalThis.fetch = async () => { throw new Error('A connection test must not send the fixture credential'); };
    });
    const popup = await context.newPage();
    await popup.goto(new URL('/src/popup.html', worker.url()).href);
    await popup.evaluate(() => { chrome.permissions.contains = async () => true; });
    await popup.getByText('连接微信读书', {exact: true}).click();
    await popup.locator('#weread-remember').waitFor();
    return {popup, worker, remember: popup.locator('#weread-remember')};
  }

  let {popup, worker, remember} = await openConnection();
  assert.equal(await remember.isChecked(), false);
  await popup.locator('#weread-key').fill('wrk-browser-restart-test');
  await popup.getByRole('button', {name: '连接', exact: true}).click();
  await popup.getByRole('button', {name: '断开连接', exact: true}).waitFor();
  await remember.check();
  await popup.getByText('已在本浏览器记住 API Key。', {exact: true}).waitFor();
  assert.equal(await worker.evaluate(async () => {
    const stores = await Promise.all(['local', 'session', 'sync'].map(area => chrome.storage[area].get('wereadApiKey')));
    return stores.some(store => Boolean(store.wereadApiKey));
  }), false);

  ({popup, remember} = await openConnection());
  assert.ok(await remember.isChecked());
  await popup.getByText('已在本浏览器记住 API Key。', {exact: true}).waitFor();
  await remember.uncheck();
  await popup.getByText('已连接，仅在本次会话保留 API Key。', {exact: true}).waitFor();

  ({popup, remember} = await openConnection());
  assert.equal(await remember.isChecked(), false);
  await popup.locator('#weread-key').fill('wrk-remove-saved-fixture');
  await remember.check();
  await popup.getByRole('button', {name: '连接', exact: true}).click();
  await popup.getByText('已在本浏览器记住 API Key。', {exact: true}).waitFor();
  await popup.getByRole('button', {name: '断开连接', exact: true}).click();
  await popup.locator('#weread-key').waitFor();

  ({popup, remember} = await openConnection());
  assert.equal(await remember.isChecked(), false);
  assert.ok(await popup.locator('#weread-key').isVisible());
});
