// Run with node --test tests/long-page-browser.cjs after installing Playwright
// and its Chromium, or point PLAYWRIGHT_MODULE at an existing installation.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function loadChromium() {
  for (const pkg of [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean)) {
    try { return require(pkg).chromium; }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
}

const chromium = loadChromium();
const browserTest = { skip: !chromium && 'Install Playwright and Chromium to run this browser test' };

async function openReader(t, savedSettings = {}) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 760 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(settings => {
    const listeners = [];
    window.chrome ??= {};
    window.chrome.storage = {
      local: {
        async get(defaults) {
          return Object.fromEntries(Object.entries(defaults).map(([key, value]) =>
            [key, Object.hasOwn(settings, key) ? settings[key] : value]));
        },
        async set(changes) {
          const notice = {};
          for (const [key, next] of Object.entries(changes)) {
            notice[key] = { oldValue: settings[key], newValue: next };
            settings[key] = next;
          }
          listeners.forEach(fn => fn(notice, 'local'));
        },
      },
      onChanged: { addListener(fn) { listeners.push(fn); } },
    };
  }, savedSettings);
  await page.goto(pathToFileURL(path.join(__dirname, 'fixtures/long-page.html')).href);
  for (const script of require('../manifest.json').content_scripts.flatMap(group => group.js)) {
    await page.addScriptTag({ path: path.join(__dirname, '..', script) });
  }
  return page;
}

test('outside clicks dismiss reading settings while preserving page and panel controls', browserTest, async t => {
  const page = await openReader(t, { longPageCount: 1 });
  const controls = page.locator('#jujian-native-reader');
  const button = controls.locator('#fab');
  const panel = controls.locator('#panel');

  await button.click();
  await panel.locator('#page-width').selectOption('900');
  assert.ok(await panel.isVisible());
  assert.equal(await button.getAttribute('aria-expanded'), 'true');

  await page.mouse.click(20, 100);
  assert.ok(await panel.isHidden());
  assert.equal(await button.getAttribute('aria-expanded'), 'false');

  await button.click();
  await page.locator('.wr_underline_wrapper').click();
  assert.ok(await panel.isHidden());
  assert.ok(await page.locator('.reviews_panel').isVisible());
});

test('the optional reading clock counts only visible activity and pauses after inactivity', browserTest, async t => {
  const page = await openReader(t);
  await page.clock.install();
  const fab = page.locator('#jujian-native-reader').locator('#fab');
  await page.evaluate(() => chrome.storage.local.set({floatingStats: true}));
  await page.clock.fastForward(3000);
  assert.equal(await fab.textContent(), '— · 00:03');

  const setVisibility = state => page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', {configurable: true, value});
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await setVisibility('hidden');
  await page.clock.fastForward(15000);
  assert.equal(await fab.textContent(), '— · 00:03');
  await setVisibility('visible');
  await page.clock.fastForward(150000);
  assert.equal(await fab.textContent(), '— · 02:03');

  await page.keyboard.press('Shift');
  await page.clock.fastForward(2000);
  assert.equal(await fab.textContent(), '— · 02:05');
  await page.evaluate(() => chrome.storage.local.set({floatingStats: false}));
  assert.equal(await fab.textContent(), '句间 · 长页');
});

test('feedback keeps the message on failure and thanks the reader after a successful send', browserTest, async t => {
  const page = await openReader(t);
  await page.evaluate(() => {
    window.feedbackRequests = [];
    chrome.runtime = {
      async sendMessage(message) {
        window.feedbackRequests.push(message);
        return ['failed', 'sent', 'reply-unavailable', 'sent'][window.feedbackRequests.length - 1];
      },
    };
  });
  const controls = page.locator('#jujian-native-reader');
  await controls.locator('#fab').click();
  const feedback = controls.locator('#feedback-dialog');
  const field = feedback.locator('textarea');
  const send = feedback.getByRole('button', {name: '发送'});
  const mode = feedback.locator('#feedback-mode');
  const email = feedback.getByLabel('回复邮箱');
  await controls.locator('#feedback-open').click();
  assert.ok(await field.evaluate(element => element.getRootNode().activeElement === element));
  await field.fill('  这里有一个显示问题。  ');
  await send.click();
  await feedback.getByText('发送未成功，请稍后重试。').waitFor();
  assert.equal(await field.inputValue(), '  这里有一个显示问题。  ');
  await send.click();
  await feedback.getByText('谢谢你的反馈，更新已在路上').waitFor();
  assert.equal(await field.inputValue(), '');
  await field.fill('想请你回复这条反馈。');
  await mode.selectOption('reply');
  await email.fill('reader@example.com');
  await send.click();
  await feedback.getByText('邮箱回复暂不可用。请稍后重试，或切换为匿名发送。').waitFor();
  assert.equal(await field.inputValue(), '想请你回复这条反馈。');
  assert.equal(await email.inputValue(), 'reader@example.com');
  await send.click();
  await feedback.getByText('谢谢你的反馈，更新已在路上').waitFor();
  assert.equal(await email.inputValue(), '');
  assert.equal(await mode.inputValue(), 'anonymous');
  assert.ok(await email.isHidden());
  const requests = await page.evaluate(() => window.feedbackRequests);
  assert.deepEqual(requests, [
    ...Array(2).fill({type: 'submit-feedback', message: '这里有一个显示问题。'}),
    ...Array(2).fill({type: 'submit-feedback', message: '想请你回复这条反馈。', replyEmail: 'reader@example.com'}),
  ]);
  await page.keyboard.press('Escape');
  assert.ok(await feedback.isHidden());
  assert.ok(await controls.locator('#panel').isVisible());
});

test('feedback appends several screenshots, removes them individually, and retains them on failure', browserTest, async t => {
  const page = await openReader(t);
  const samplePngs = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 40;
    const context = canvas.getContext('2d');
    window.feedbackRequests = [];
    chrome.runtime = {
      async sendMessage(message) {
        window.feedbackRequests.push(message);
        return window.feedbackRequests.length === 1 ? 'image-unavailable' : 'sent';
      },
    };
    return ['#2e6750', '#132492', '#cc386d'].map(color => {
      context.fillStyle = color;
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    });
  });
  const controls = page.locator('#jujian-native-reader');
  await controls.locator('#fab').click();
  await controls.locator('#feedback-open').click();
  const dialog = controls.locator('#feedback-dialog');
  const preview = dialog.locator('#feedback-image-preview');
  const send = dialog.getByRole('button', {name: '发送', exact: true});
  const addScreenshots = async (...indices) => {
    const selection = page.waitForEvent('filechooser');
    await dialog.getByRole('button', {name: '添加图片'}).click();
    await (await selection).setFiles(indices.map(index => ({name: `private-name-${index}.png`,
      mimeType: 'image/png', buffer: Buffer.from(samplePngs[index], 'base64')})));
  };
  await addScreenshots(0, 1);
  await dialog.getByText('已添加 2 张', {exact: true}).waitFor();
  assert.equal(await preview.locator('canvas').count(), 0, 'page scripts cannot read the canvas previews');
  await dialog.getByRole('button', {name: '移除第 1 张图片'}).click();
  await dialog.getByText('已添加 1 张', {exact: true}).waitFor();
  await addScreenshots(2);
  await dialog.getByText('已添加 2 张', {exact: true}).waitFor();
  await dialog.locator('#feedback-mode').selectOption('reply');
  await dialog.getByLabel('回复邮箱').fill('reader@example.com');
  await send.evaluate(element => element.form.requestSubmit());
  assert.equal(await page.evaluate(() => window.feedbackRequests.length), 0);
  await send.click();
  await dialog.getByText('图片发送暂不可用。请稍后重试，或移除图片后发送。').waitFor();
  assert.ok(await preview.isVisible());
  assert.equal(await dialog.getByText('已添加 2 张', {exact: true}).count(), 1);
  await send.click();
  await dialog.getByText('谢谢你的反馈，更新已在路上').waitFor();
  assert.ok(await preview.isHidden());
  const requests = await page.evaluate(() => window.feedbackRequests);
  assert.deepEqual(requests, Array(2).fill({type: 'submit-feedback', message: '',
    replyEmail: 'reader@example.com', images: samplePngs.slice(1).map(base64 => ({mimeType: 'image/png', base64}))}));
});

test('a six-page layout scrolls to a clickable native mark and advances without skipping lines', browserTest, async (t) => {
  const page = await openReader(t, { longPageCount: 1 });
  const chapter = page.locator('.readerChapterContent');
  const setting = (values) => page.evaluate(v => chrome.storage.local.set(v), values);
  const capacity = async () => Number(await chapter.getAttribute('data-capacity'));
  await page.waitForFunction(() => document.querySelectorAll('.wr_canvasContainer canvas').length === 1);
  const ordinary = await capacity();
  const ordinaryHeight = await chapter.evaluate(el => el.clientHeight);
  const panel = page.locator('#jujian-native-reader');
  await panel.locator('#fab').click();
  await panel.locator('#page-count').selectOption('6');
  await panel.locator('#close').click();
  await page.waitForFunction(old => Number(document.querySelector('main').dataset.capacity) >= 6 * old, ordinary);
  const combined = await capacity();
  t.diagnostic(`Synthetic 1400 × 760 viewport: ${ordinary} ordinary rows, ${combined} long-page rows.`);
  assert.equal(await chapter.evaluate(el => el.clientHeight), 6 * ordinaryHeight);
  const underline = page.locator('.wr_underline_wrapper');
  const markAtTop = await underline.boundingBox();
  assert.ok(markAtTop.y > 4 * 760, 'final marked line should be well below the viewport');
  await page.mouse.move(markAtTop.x + 30, 440);
  await page.mouse.wheel(0, markAtTop.y);
  await page.waitForFunction(() => scrollY > 3 * 760);
  assert.equal(await chapter.getAttribute('data-first'), '1', 'wheel must scroll without changing the logical page');
  const visibleMark = await underline.boundingBox();
  const clickAt = { x: visibleMark.x + 20, y: visibleMark.y + visibleMark.height / 2 };
  assert.ok(clickAt.y > 0 && clickAt.y < 760, 'the lower mark must be reachable without a scripted scroll');
  await checkNativeOrigin(page);
  await page.mouse.click(clickAt.x, clickAt.y);
  const modal = page.locator('.reviews_panel');
  assert.match(await modal.innerText(), new RegExp('段落 ' + combined + ' 的想法'));
  const bounds = await modal.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 760, 'native discussion must fit the visible viewport');
  await page.getByRole('button', { name: '关闭想法' }).click();
  await page.getByRole('button', { name: '下一页' }).click();
  assert.equal(Number(await chapter.getAttribute('data-first')), combined + 1);
  await page.waitForFunction(() => scrollY < 2);
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => scrollY > 100);
  assert.equal(Number(await chapter.getAttribute('data-first')), combined + 1, 'PageDown should scroll inside the new page after a pager click');
  await setting({ longPageCount: 8 });
  await page.waitForFunction(height => document.querySelector('main').clientHeight === height, 8 * ordinaryHeight);
  await setting({ longPageCount: 1 });
  await page.waitForFunction(old => Number(document.querySelector('main').dataset.capacity) === old, ordinary);
  assert.equal(await chapter.locator('canvas').count(), 1);
  await setting({ singlePageEnabled: false });
  await page.waitForFunction(() => document.body.clientWidth === 1400);
});

async function measureInk(page) {
  // Read the rightmost glyph in the final painted line, then project its pixel
  // into viewport coordinates. This catches merely enlarging an empty frame,
  // hiding one canvas, or stretching an unchanged bitmap.
  return page.locator('.wr_canvasContainer').evaluate(layer => {
    const canvases = [...layer.querySelectorAll('canvas')];
    const canvas = canvases[0];
    const context = canvas.getContext('2d');
    const pixels = context.getImageData(0, canvas.height - 28, canvas.width, 28).data;
    let minX = canvas.width, maxX = -1;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < 24) continue;
      const x = ((i - 3) / 4) % canvas.width;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
    const bounds = canvas.getBoundingClientRect();
    const sheet = layer.closest('.readerChapterContent').getBoundingClientRect();
    return {
      columns: canvases.length,
      paperLeft: sheet.left,
      paperRight: sheet.right,
      inkLeft: minX < canvas.width ? bounds.left + minX : null,
      inkRight: maxX >= 0 ? bounds.left + maxX : null,
      inkWidth: Math.max(0, maxX - minX + 1),
      bitmapWidth: canvas.width,
      displayWidth: bounds.width,
      viewport: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
}

test('typography settings reflow the native page and reset to the reader defaults', browserTest, async t => {
  const page = await openReader(t);
  const panel = page.locator('#jujian-native-reader');
  const chapter = page.locator('main');
  await panel.locator('#fab').click();
  const initialCapacity = Number(await chapter.getAttribute('data-capacity'));
  await panel.locator('#readerFontSize').selectOption('24px');
  await panel.locator('#readerLineHeight').selectOption('2.2');
  await panel.locator('#readerFontFamily').selectOption('SimSun,"Songti SC",serif');
  const styles = await page.locator('.preRenderContent p').evaluate(para => {
    const {fontSize, fontFamily, lineHeight} = getComputedStyle(para);
    return {fontSize, fontFamily, lineHeight};
  });
  assert.equal(styles.fontSize, '24px');
  assert.equal(styles.lineHeight, '52.8px');
  assert.match(styles.fontFamily, /SimSun/);
  const reflowedCapacity = Number(await chapter.getAttribute('data-capacity'));
  assert.ok(reflowedCapacity < initialCapacity);
  await panel.locator('#close').click();
  const mark = page.locator('.wr_underline_wrapper');
  await mark.scrollIntoViewIfNeeded();
  await checkNativeOrigin(page);
  await mark.click();
  assert.match(await page.locator('.reviews_panel').innerText(), new RegExp('段落 '+reflowedCapacity+' 的想法'));
  await page.getByRole('button', { name: '关闭想法' }).click();
  await page.evaluate(() => chrome.storage.local.set({readerFontSize:'',readerLineHeight:'',readerFontFamily:''}));
  assert.equal(Number(await chapter.getAttribute('data-capacity')), initialCapacity);
});

test('local wallpaper and colors apply without moving the page or underline', browserTest, async t => {
  const page = await openReader(t);
  const panel = page.locator('#jujian-native-reader');
  const chapter = page.locator('main');
  const underline = page.locator('.wr_underline_wrapper');
  const initialBounds = await underline.boundingBox();
  await panel.locator('#fab').click();
  await panel.locator('.jujian-appearance summary').click();
  const background = panel.locator('#reader-background');
  await background.selectOption('amber');
  const amber = await chapter.evaluate(node => getComputedStyle(node).backgroundColor);
  await background.selectOption('green');
  assert.notEqual(await chapter.evaluate(node => getComputedStyle(node).backgroundColor), amber);
  const surround = page.locator('.readerChapterContent_container');
  const matchingOuter = await surround.evaluate(node => getComputedStyle(node).backgroundColor);
  await panel.locator('#reader-outer-background').selectOption('native');
  assert.notEqual(await surround.evaluate(node => getComputedStyle(node).backgroundColor), matchingOuter);
  await panel.locator('#reader-outer-background').selectOption('custom');
  await panel.locator('#reader-outer-color').fill('#fcaabb');
  await panel.locator('#reader-outer-color').dispatchEvent('change');
  assert.notEqual(await surround.evaluate(node => getComputedStyle(node).backgroundColor), matchingOuter);
  await panel.locator('#reader-text-color-enabled').check();
  await panel.locator('#reader-text-color').fill('#123456');
  await panel.locator('#reader-text-color').dispatchEvent('change');
  assert.match(await chapter.locator('canvas').first().evaluate(node => getComputedStyle(node).filter), /jujian-text-color-filter/);
  assert.equal(await page.locator('#jujian-text-color-filter feFlood').getAttribute('flood-color'), '#123456');
  await panel.locator('#reader-text-color-enabled').uncheck();
  await background.selectOption('custom');
  assert.ok(await panel.locator('#reader-background-color').isVisible());
  await background.selectOption('wallpaper');
  await panel.locator('#reader-wallpaper').setInputFiles(path.join(__dirname, '../icons/128.png'));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('main')).backgroundImage.includes('data:image/webp'));
  const fit = panel.locator('#reader-wallpaper-fit');
  assert.equal(await fit.inputValue(), 'contain');
  const fitSize = await chapter.evaluate(node => getComputedStyle(node).backgroundSize);
  await fit.selectOption('cover');
  assert.notEqual(await chapter.evaluate(node => getComputedStyle(node).backgroundSize), fitSize);
  const initialPosition = await chapter.evaluate(node => getComputedStyle(node).backgroundPosition);
  const vertical = panel.locator('#reader-wallpaper-y');
  await vertical.fill('100');
  await vertical.dispatchEvent('change');
  assert.notEqual(await chapter.evaluate(node => getComputedStyle(node).backgroundPosition), initialPosition);
  const range = panel.locator('#reader-wallpaper-opacity');
  await range.fill('45');
  await range.dispatchEvent('change');
  await page.waitForFunction(() => document.getElementById('jujian-appearance-style').textContent.includes('55%'));
  assert.equal(await panel.locator('#wallpaper-opacity-value').innerText(), '45%');
  assert.deepEqual(await underline.boundingBox(), initialBounds);
  await panel.locator('#reader-wallpaper-remove').click();
  assert.equal(await chapter.evaluate(node => getComputedStyle(node).backgroundImage), 'none');
  await background.selectOption('native');
  assert.equal(await chapter.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
});

test('the settings panel can follow the outer reading background with readable controls', browserTest, async t => {
  const page = await openReader(t);
  const controls = page.locator('#jujian-native-reader');
  const button = controls.locator('#fab');
  const panel = controls.locator('#panel');
  const follow = panel.getByLabel('设置面板跟随外侧背景');
  const paint = () => panel.evaluate(element => {
    const styles = getComputedStyle(element);
    const viewport = element.getRootNode().getElementById('fab');
    return {background: styles.backgroundColor, color: styles.color,
      button: getComputedStyle(viewport).backgroundColor,
      link: getComputedStyle(element.querySelector('.project-links a')).color,
      scheme: getComputedStyle(element.querySelector('select')).colorScheme};
  });
  const afterPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  await button.click();
  await panel.locator('.jujian-appearance summary').click();
  const initial = await paint();
  assert.equal(initial.background, 'rgb(248, 251, 248)');
  assert.equal(await follow.isChecked(), false);
  await follow.check();
  await afterPaint();
  assert.deepEqual(await paint(), {
    background: 'rgb(38, 38, 40)', color: 'rgb(255, 255, 255)', button: 'rgb(38, 38, 40)',
    link: 'rgb(255, 255, 255)', scheme: 'dark',
  });

  await page.evaluate(() => document.querySelector('#app').classList.add('wr_whiteTheme'));
  await panel.locator('#reader-outer-background').selectOption('custom');
  await panel.locator('#reader-outer-color').fill('#fcbcab');
  await panel.locator('#reader-outer-color').dispatchEvent('change');
  await afterPaint();
  const custom = await paint();
  assert.notEqual(custom.background, 'rgb(244, 245, 247)');
  assert.equal(custom.background, custom.button);
  assert.equal(custom.color, 'rgb(0, 0, 0)');
  assert.equal(custom.link, custom.color);
  assert.equal(custom.scheme, 'light');
  assert.equal((await page.evaluate(() => chrome.storage.local.get(jujianAppearance.defaults))).readerPanelFollowsBackground, true);

  await follow.uncheck();
  await afterPaint();
  const restored = await paint();
  assert.equal(restored.background, initial.background);
  assert.equal(restored.link, initial.link);
  assert.equal(restored.scheme, initial.scheme);
});

test('discussion colors and local images persist independently from the book background', browserTest, async t => {
  const page = await openReader(t, {longPageCount: 1, readerBackground: 'green'});
  const chapter = page.locator('main');
  const paperColor = await chapter.evaluate(node => getComputedStyle(node).backgroundColor);
  await page.locator('.wr_underline_wrapper').click();
  const discussion = page.locator('.reviews_panel');
  const nativeColor = await discussion.evaluate(node => getComputedStyle(node).backgroundColor);
  const nativeBounds = await discussion.boundingBox();
  const controls = page.locator('#jujian-native-reader');
  await controls.locator('#fab').click();
  const settings = controls.locator('#discussion-settings');
  await settings.locator('summary').click();
  const mode = settings.locator('#discussion-background');
  await mode.selectOption('amber');
  const amber = await discussion.evaluate(node => getComputedStyle(node).backgroundColor);
  assert.notEqual(amber, nativeColor);
  await mode.selectOption('green');
  assert.notEqual(await discussion.evaluate(node => getComputedStyle(node).backgroundColor), amber);
  await mode.selectOption('custom');
  await settings.locator('#discussion-background-color').fill('#123456');
  await settings.locator('#discussion-background-color').dispatchEvent('change');
  assert.equal((await page.evaluate(() => chrome.storage.local.get({discussionCustomColor: ''}))).discussionCustomColor, '#123456');
  await mode.selectOption('wallpaper');
  const file = settings.locator('#discussion-wallpaper');
  await file.setInputFiles(path.join(__dirname, '../icons/128.png'));
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.reviews_panel')).backgroundImage.includes('data:image/webp'));
  const imageSettings = await page.evaluate(() => chrome.storage.local.get({discussionWallpaper: ''}));
  await file.setInputFiles({name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid image')});
  await settings.locator('#discussion-background-status').getByText('图片无法读取或保存。请换一张 25 MB 以内的图片。').waitFor();
  assert.deepEqual(await page.evaluate(() => chrome.storage.local.get({discussionWallpaper: ''})), imageSettings);
  await settings.locator('#discussion-wallpaper-fit').selectOption('cover');
  for (const [name, value] of [['x', '25'], ['y', '75'], ['opacity', '55']]) {
    const slider = settings.locator(`#discussion-wallpaper-${name}`);
    await slider.fill(value);
    await slider.dispatchEvent('change');
  }
  assert.equal(await discussion.evaluate(node => getComputedStyle(node).backgroundSize), '100% 100%, cover');
  assert.equal(await discussion.evaluate(node => getComputedStyle(node).backgroundPosition), '50% 50%, 25% 75%');
  assert.equal(await discussion.evaluate(node => getComputedStyle(node).getPropertyValue('--jujian-discussion-image-tint')), '45%');
  assert.deepEqual(await discussion.boundingBox(), nativeBounds, 'background changes must not move the discussion');
  assert.equal(await chapter.evaluate(node => getComputedStyle(node).backgroundColor), paperColor);

  const saved = await page.evaluate(() => chrome.storage.local.get({
    ...jujianDiscussion.defaults, readerBackground: 'native',
  }));
  const reopened = await openReader(t, saved);
  await reopened.locator('.wr_underline_wrapper').click();
  assert.match(await reopened.locator('.reviews_panel').evaluate(node => getComputedStyle(node).backgroundImage), /data:image\/webp/);
  // The toolbar popup shares the same controls and image processing code.
  await reopened.goto(pathToFileURL(path.join(__dirname, '../src/popup.html')).href);
  const popupSettings = reopened.locator('#discussion-settings');
  await popupSettings.locator('summary').click();
  assert.equal(await popupSettings.locator('#discussion-background').inputValue(), 'wallpaper');
  assert.equal(await popupSettings.locator('#discussion-wallpaper-opacity').inputValue(), '55');
  await popupSettings.locator('#discussion-wallpaper-remove').click();
  assert.equal((await reopened.evaluate(() => chrome.storage.local.get({discussionWallpaper: 'missing'}))).discussionWallpaper, '');
  await popupSettings.locator('#discussion-wallpaper').setInputFiles(path.join(__dirname, '../icons/128.png'));
  await reopened.waitForFunction(async () => Boolean((await chrome.storage.local.get({discussionWallpaper: ''})).discussionWallpaper));

  await settings.locator('#discussion-wallpaper-remove').click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('jujian-discussion-background'));
  await mode.selectOption('amber');
  await mode.selectOption('native');
  assert.equal(await discussion.evaluate(node => getComputedStyle(node).backgroundColor), nativeColor);
});

test('the narrow long page reaches the bottom of the window', browserTest, async t => {
  const page = await openReader(t);
  await page.setViewportSize({ width: 540, height: 600 });
  await page.waitForFunction(() => document.querySelector('main').clientHeight === innerHeight * 6);
  const {paperBottom, documentBottom} = await page.evaluate(() => ({
    paperBottom: document.querySelector('main').getBoundingClientRect().bottom + scrollY,
    documentBottom: document.documentElement.scrollHeight,
  }));
  assert.equal(paperBottom, documentBottom);
  const pager = page.getByRole('button', { name: '下一页' });
  await pager.click();
  await page.waitForFunction(() => scrollY < 2);
});

test('word lookup stays in view when opened deep into a long page', browserTest, async t => {
  const page = await openReader(t, {longPageCount: 8});
  await page.addStyleTag({content: `
    .reader_float_search_panel_wrapper { position: absolute; inset: 0; display: flex; pointer-events: none; z-index: 4; }
    .reader_float_search_panel_wrapper .float_panel_position_wrapper { display: flex; align-items: center; }
    .search_panel { display: flex; flex-direction: column; margin: auto; width: 420px; background: white; pointer-events: auto; }
    .search_panel .reader_float_panel_content_wrapper { overflow-y: auto; }
  `});
  await page.locator('.readerChapterContent').evaluate(chapter => {
    // WeRead centers a full-height positioner in the chapter in single-column mode.
    chapter.insertAdjacentHTML('beforeend', `
      <div class="reader_float_search_panel_wrapper"><div class="float_panel_position_wrapper" style="position: unset; margin: auto; height: 100%">
        <section class="search_panel" style="display: none">
          <header class="search_panel_header_wrapper">查询 <button type="button">关闭查询</button></header>
          <div class="reader_float_panel_content_wrapper"></div>
        </section>
      </div></div>
    `);
    const searchPanel = chapter.querySelector('.search_panel');
    const searchContent = searchPanel.querySelector('.reader_float_panel_content_wrapper');
    const lookup = document.createElement('button');
    lookup.textContent = '查询选中文字';
    lookup.style.cssText = 'position:absolute;top:2400px;left:80px';
    lookup.onclick = () => {
      searchPanel.style.display = '';
      searchContent.textContent = '查询中';
      requestAnimationFrame(() => {
        searchContent.innerHTML = '<div class="union_search_card_dict"><p>长风 · cháng fēng</p>' +
          '<p>远处吹来的风。这里是一条示例释义。</p>'.repeat(45) + '<p>释义结束</p></div>';
      });
    };
    searchPanel.querySelector('button').onclick = () => { searchPanel.style.display = 'none'; };
    chapter.querySelector('.renderTargetContainer').append(lookup);
  });
  await page.setViewportSize({width: 400, height: 500});
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--jujian-viewport-width') === '400px' &&
    document.querySelector('.readerChapterContent').clientHeight > 2700);
  await page.evaluate(() => window.scrollTo(0, 2200));
  const bookScroll = await page.evaluate(() => window.scrollY);
  assert.ok(bookScroll > 2000);
  await page.getByRole('button', {name: '查询选中文字'}).click();

  const panel = page.locator('.search_panel');
  const scroller = panel.locator('.reader_float_panel_content_wrapper');
  const result = panel.getByText('长风 · cháng fēng');
  await result.waitFor();
  const bounds = await panel.boundingBox();
  const firstResult = await result.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 500, `lookup panel is out of view: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 400);
  assert.ok(firstResult.y >= bounds.y && firstResult.y + firstResult.height <= 500);
  assert.equal(await page.evaluate(() => window.scrollY), bookScroll);

  await scroller.hover();
  await page.mouse.wheel(0, 420);
  await page.waitForFunction(() => document.querySelector('.search_panel .reader_float_panel_content_wrapper').scrollTop > 0);
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const lastResult = await panel.getByText('释义结束').boundingBox();
  assert.ok(lastResult.y >= bounds.y && lastResult.y + lastResult.height <= 500);
  await page.mouse.wheel(0, 420);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => window.scrollY), bookScroll);

  await panel.getByRole('button', {name: '关闭查询'}).click();
  await panel.waitFor({state: 'hidden'});
  assert.equal(await page.evaluate(() => window.scrollY), bookScroll);
});

test('scrolling a discussion keeps the book in place until the panel closes', browserTest, async t => {
  const page = await openReader(t);
  await page.locator('.wr_underline_wrapper').click();
  const detail = page.locator('.reader_float_panel_reviewDetail');
  await detail.evaluate(panel => {
    const scrollArea = document.createElement('div');
    scrollArea.className = 'reader_float_panel_reviewDetail_scroll_area';
    scrollArea.style.cssText = 'height:220px;overflow-y:auto';
    const comment = panel.querySelector('.reader_float_panel_reviewDetail_comment_list_item_content');
    for (let i = 0; i < 30; i++) scrollArea.append(comment.cloneNode(true));
    panel.prepend(scrollArea);
  });
  const scrollArea = detail.locator('.reader_float_panel_reviewDetail_scroll_area');
  // Keep room to scroll in both directions behind the discussion.
  await page.evaluate(() => scrollTo(0, 1000));
  await page.waitForFunction(() => scrollY === 1000);
  await scrollArea.hover();
  await page.mouse.wheel(0, 160);
  await page.waitForFunction(() => document.querySelector('.reader_float_panel_reviewDetail_scroll_area').scrollTop > 0);

  const bookPosition = () => page.evaluate(() => scrollY);
  const wheelAndCheck = async delta => {
    await page.mouse.wheel(0, delta);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await bookPosition(), 1000);
  };
  await scrollArea.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await wheelAndCheck(480);
  await scrollArea.evaluate(el => { el.scrollTop = 0; });
  await wheelAndCheck(-480);
  assert.ok(await page.evaluate(() => document.elementFromPoint(20, 100).matches('.wr_mask')));
  await page.mouse.move(20, 100);
  await wheelAndCheck(480);

  await page.getByRole('button', { name: '关闭想法' }).click();
  await page.mouse.move(20, 100);
  await page.mouse.wheel(0, 320);
  await page.waitForFunction(() => scrollY > 1000);
});

test('the discussion panel widens on desktop and keeps larger text in the mini window', browserTest, async t => {
  const page = await openReader(t, { longPageCount: 1 });
  await page.waitForFunction(() => document.documentElement.classList.contains('jujian-single-page'));
  await page.locator('.wr_underline_wrapper').click();
  const panel = page.locator('.reviews_panel');
  const thought = panel.locator('.reader_float_panel_reviewDetail_content p');
  const comment = panel.locator('.reader_float_panel_reviewDetail_comment_list_item_content').first();
  const reply = panel.locator('.reader_float_panel_reviewDetail_comment_list_item_content_reply');
  const fontSize = locator => locator.evaluate(node => getComputedStyle(node).fontSize);
  assert.equal((await panel.boundingBox()).width, 600);
  assert.equal(await fontSize(thought), '20px');
  assert.equal(await fontSize(comment), '18px');
  assert.equal(await fontSize(reply), '18px');

  await page.setViewportSize({ width: 540, height: 600 });
  await page.waitForFunction(() => document.querySelector('.reviews_panel').offsetWidth === 516);
  const bounds = await panel.boundingBox();
  assert.ok(bounds.x >= 12 && bounds.x + bounds.width <= 528, 'leave a gutter on both sides');
  assert.equal(await fontSize(comment), '18px');
  await page.getByRole('button', { name: '关闭想法' }).click();
  assert.equal(await panel.count(), 0);
});

test('side discussions make room beside the open book without repaginating it', browserTest, async t => {
  const page = await openReader(t, {longPageCount: 1});
  const controls = page.locator('#jujian-native-reader');
  const chapter = page.locator('.readerChapterContent');
  const mark = page.locator('.wr_underline_wrapper');
  const panel = page.locator('.reviews_panel');
  const original = await chapter.boundingBox();
  await controls.locator('#fab').click();
  const settings = controls.locator('#discussion-settings');
  await settings.locator('summary').click();
  const position = settings.locator('#discussionPosition');
  assert.equal(await position.inputValue(), 'center');
  await position.selectOption('right');
  await controls.locator('#close').click();
  assert.deepEqual(await chapter.boundingBox(), original);

  await mark.click();
  const positioner = page.locator('.float_panel_position_wrapper');
  await positioner.evaluate(node => { node.style.cssText = 'position:absolute;left:100px;top:0;margin:auto'; });
  const right = await panel.boundingBox();
  const paperOnLeft = await chapter.boundingBox();
  assert.equal(right.x + right.width, 1388);
  assert.ok(paperOnLeft.x + paperOnLeft.width < right.x);
  assert.equal(paperOnLeft.width, original.width);

  await controls.locator('#fab').click();
  await position.selectOption('left');
  await controls.locator('#close').click();
  const left = await panel.boundingBox();
  const paperOnRight = await chapter.boundingBox();
  assert.equal(left.x, 12);
  assert.ok(left.x + left.width < paperOnRight.x);
  assert.equal(paperOnRight.width, original.width);
  await page.getByRole('button', {name: '关闭想法'}).click();
  assert.deepEqual(await chapter.boundingBox(), original);

  await page.setViewportSize({width: 540, height: 600});
  await page.waitForFunction(() => document.querySelector('main').clientWidth === innerWidth);
  await mark.click();
  const narrow = await panel.boundingBox();
  assert.equal(narrow.x, 12);
  assert.ok(narrow.x + narrow.width <= 528);
});

test('right-side comments stay visible when opened deep into a long page', browserTest, async t => {
  const page = await openReader(t, {
    longPageCount: 8,
    singlePageFitWidth: false,
    singlePageWidth: 1000,
    discussionPosition: 'right',
    discussionWidth: '800px',
    discussionFontSize: '25px',
  });
  await page.setViewportSize({width: 1880, height: 910});
  await page.waitForFunction(() => document.querySelector('.wr_horizontalReader').clientWidth === innerWidth &&
    document.querySelector('.readerChapterContent').offsetWidth === 1000);
  const mark = page.locator('.wr_underline_wrapper');
  await mark.click();
  const scroll = await page.evaluate(() => scrollY);
  assert.ok(scroll > 3 * 910);
  const panel = page.locator('.reviews_panel');
  const bounds = await panel.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 910, JSON.stringify(bounds));
  assert.equal(bounds.x + bounds.width, 1868);
  await panel.getByRole('button', {name: '关闭想法'}).click();
  assert.equal(await page.evaluate(() => scrollY), scroll);
});

test('side discussions scroll independently and switch on a single click on another mark', browserTest, async t => {
  const page = await openReader(t, {discussionPosition: 'right'});
  const paper = page.locator('.readerChapterContent');
  await page.waitForFunction(() => document.documentElement.classList.contains('jujian-discussion-split'));
  await page.locator('.wr_underline_wrapper').evaluate(underline => {
    for (const [name, top] of [['A', 460], ['B', 920]]) {
      const mark = underline.cloneNode();
      mark.dataset.line = name;
      mark.style.top = top + 'px';
      mark.onclick = underline.onclick;
      underline.parentElement.append(mark);
    }
  });
  const panel = page.locator('.reviews_panel');
  await page.locator('[data-line="A"]').click();
  await panel.getByText('段落 A 的想法').waitFor();
  await panel.evaluate(node => {
    const comments = document.createElement('div');
    comments.className = 'reader_float_panel_content_wrapper';
    comments.style.cssText = 'height:150px;overflow:auto';
    const text = node.querySelector('.reader_float_panel_reviewDetail_comment_list_item_content');
    for (let i = 0; i < 20; i++) comments.append(text.cloneNode(true));
    node.append(comments);
  });
  const comments = panel.locator('.reader_float_panel_content_wrapper');
  await comments.hover();
  await page.mouse.wheel(0, 150);
  await page.waitForFunction(() => document.querySelector('.reader_float_panel_content_wrapper').scrollTop > 0);
  await comments.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const initialBookScroll = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 300);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => scrollY), initialBookScroll);
  const commentScroll = await comments.evaluate(node => node.scrollTop);

  const bounds = await paper.boundingBox();
  await page.mouse.move(bounds.x + 100, 450);
  await page.mouse.wheel(0, 360);
  await page.waitForFunction(y => scrollY > y, initialBookScroll);
  assert.equal(await comments.evaluate(node => node.scrollTop), commentScroll);
  await panel.evaluate(node => {
    window.originalDiscussion = node;
    const detail = document.createElement('div');
    detail.className = 'reader_float_panel_reviewDetail_header';
    detail.style.position = 'absolute';
    detail.innerHTML = '<button class="reader_float_panel_header_backBtn">返回想法</button>';
    detail.firstElementChild.onclick = () => detail.remove();
    node.append(detail);
  });
  const beforeSwitch = await panel.boundingBox();
  const paperBeforeSwitch = await paper.boundingBox();
  const scrollBeforeSwitch = await page.evaluate(() => scrollY);
  await page.locator('[data-line="B"]').click();
  await panel.getByText('段落 B 的想法').waitFor();
  assert.equal(await comments.evaluate(node => node.scrollTop), 0, 'start the new discussion at the top');
  assert.equal(await panel.count(), 1);
  assert.ok(await panel.evaluate(node => node === window.originalDiscussion), 'reuse the existing panel');
  assert.equal(await panel.getByRole('button', {name: '返回想法'}).count(), 0);
  const afterSwitch = await panel.boundingBox();
  assert.equal(afterSwitch.x, beforeSwitch.x);
  assert.equal(afterSwitch.y, beforeSwitch.y);
  assert.equal((await paper.boundingBox()).x, paperBeforeSwitch.x);
  assert.equal(await page.evaluate(() => scrollY), scrollBeforeSwitch);
});

test('discussion settings save from both panels and fit the reading window', browserTest, async t => {
  const page = await openReader(t, { longPageCount: 1 });
  const controls = page.locator('#jujian-native-reader');
  await controls.locator('#fab').click();
  const settings = controls.locator('#discussion-settings');
  const width = settings.locator('#discussionWidth');
  assert.ok(await width.isHidden());
  await settings.locator('summary').click();
  await width.selectOption('760px');
  await settings.locator('#discussionHeight').selectOption('640px');
  const family = 'KaiTi,"Kaiti SC",serif';
  await settings.locator('#discussionFontFamily').selectOption(family);
  await settings.locator('#discussionFontSize').selectOption('24px');

  const expected = {
    discussionWidth: '760px',
    discussionHeight: '640px',
    discussionFontFamily: family,
    discussionFontSize: '24px',
  };
  assert.deepEqual(await page.evaluate(defaults => chrome.storage.local.get(defaults),
    Object.fromEntries(Object.keys(expected).map(key => [key, null]))), expected);

  await controls.locator('#close').click();
  await page.locator('.wr_underline_wrapper').click();
  const panel = page.locator('.reviews_panel');
  const size = async () => {
    const { width, height } = await panel.boundingBox();
    return [width, height];
  };
  assert.deepEqual(await size(), [760, 640]);
  const paragraphs = panel.locator('.reader_float_panel_reviewDetail_content p, .reader_float_panel_reviewDetail_comment_list_item_content');
  const styles = await paragraphs.evaluateAll(nodes => nodes.map(node => {
    const {fontSize, fontFamily} = getComputedStyle(node);
    return [fontSize, fontFamily];
  }));
  for (const [fontSize, fontFamily] of styles) {
    assert.equal(fontSize, '24px');
    assert.match(fontFamily, /^KaiTi,/);
  }

  await page.setViewportSize({ width: 540, height: 480 });
  await page.waitForFunction(() => document.querySelector('.reviews_panel').offsetWidth === 516);
  assert.deepEqual(await size(), [516, 420]);

  const popup = await openReader(t, expected);
  await popup.goto(pathToFileURL(path.join(__dirname, '../src/popup.html')).href);
  const popupSettings = popup.locator('#discussion-settings');
  assert.ok(await popupSettings.locator('#discussionWidth').isHidden());
  await popupSettings.locator('summary').click();
  assert.equal(await popupSettings.locator('#discussionHeight').inputValue(), '640px');
  await popupSettings.locator('#discussionFontSize').selectOption('28px');
  assert.deepEqual(await popup.evaluate(() => chrome.storage.local.get({discussionFontSize: ''})),
    { discussionFontSize: '28px' });
});

async function checkNativeOrigin(page) {
  // Native selection reconstructs the page origin using offsetParent geometry
  // and the space left in the document used for calculating the column count.
  const origin = await page.locator('.renderTargetContainer').evaluate(el => {
    const chapter = el.closest('.readerChapterContent');
    const root = document.documentElement, body = document.body;
    const marginX = Math.max(0, (Math.min(root.clientWidth, body.clientWidth) - chapter.clientWidth) / 2);
    const marginY = Math.max(0, (Math.min(root.clientHeight, body.clientHeight) - chapter.clientHeight) / 2);
    const bounds = el.getBoundingClientRect();
    return {
      actualX: bounds.left + scrollX, nativeX: el.offsetLeft + marginX,
      actualY: bounds.top + scrollY, nativeY: el.offsetTop + marginY,
    };
  });
  assert.ok(Math.abs(origin.actualX - origin.nativeX) < 2, `native X should match centered ink: ${JSON.stringify(origin)}`);
  assert.ok(Math.abs(origin.actualY - origin.nativeY) < 2, `native Y should match centered ink: ${JSON.stringify(origin)}`);
  return origin;
}

test('one native column follows scrolling-mode line widths and stays centered up to 1800px', browserTest, async t => {
  const page = await openReader(t);
  const setting = values => page.evaluate(v => chrome.storage.local.set(v), values);
  for (const [width, canvasWidth] of [[1400, 800], [1800, 800], [1200, 616], [1000, 488], [760, 620]]) {
    await page.setViewportSize({ width, height: 760 });
    // Wait for native synthetic repagination, including any scheduled resize.
    await page.waitForFunction(() => document.querySelectorAll('.wr_canvasContainer canvas').length === 1);
    await page.waitForFunction(({ width, canvasWidth }) =>
      document.querySelector('.wr_horizontalReader').clientWidth === width &&
      document.querySelector('canvas')?.width === canvasWidth,
    { width, canvasWidth });
    const ink = await measureInk(page);
    assert.equal(ink.columns, 1);
    const rightMargin = ink.viewport - ink.paperRight;
    assert.ok(Math.abs(ink.paperLeft - rightMargin) < 2, `sheet should be centered: ${JSON.stringify(ink)}`);
    assert.equal(ink.paperRight - ink.paperLeft, canvasWidth + 140);
    assert.ok(Math.abs(ink.inkLeft - ink.paperLeft - 70) <= 2, 'canvas should align with the native inner margin');
    assert.ok(ink.paperRight - ink.inkRight >= 70 && ink.paperRight - ink.inkRight <= 90, 'the last rendered glyph should reach the native right margin');
    assert.equal(ink.bitmapWidth, ink.displayWidth, 'glyph sizes should not depend on horizontal bitmap stretching');
    assert.ok(ink.inkLeft >= 0 && ink.inkRight < ink.viewport, 'the first and final glyph must both be on screen');
    assert.ok(ink.scrollWidth <= ink.viewport + 1, 'must fit without horizontal scrolling');
    t.diagnostic(`${ink.viewport}px: sheet margins ${Math.round(ink.paperLeft)}/${Math.round(rightMargin)}px, single-column ink x=${Math.round(ink.inkLeft)}..${Math.round(ink.inkRight)}.`);
    const marked = page.locator('.wr_underline_wrapper');
    await marked.scrollIntoViewIfNeeded();
    await checkNativeOrigin(page);
    const bounds = await marked.boundingBox();
    const x = bounds.x + bounds.width / 2;
    assert.ok(x > ink.paperLeft + (ink.paperRight - ink.paperLeft) * 0.7);
    await page.mouse.click(x, bounds.y + 12);
    assert.match(await page.locator('.reviews_panel').innerText(), new RegExp('段落 ' + await marked.getAttribute('data-line') + ' 的想法'));
    await page.getByRole('button', { name: '关闭想法' }).click();
  }
  await page.setViewportSize({ width: 1600, height: 760 });
  await setting({ singlePageFitWidth: false, singlePageWidth: 820 });
  await page.waitForFunction(() => document.querySelector('canvas').width <= 820);
  const fixed = await measureInk(page);
  const left = fixed.inkLeft, right = fixed.viewport - fixed.inkRight;
  assert.ok(Math.abs(left - right) <= 35, `manual width should center the text: left=${left}, right=${right}`);
  assert.equal(fixed.columns, 1);
  assert.ok(fixed.inkWidth < 820);
  for (const long of [true, false]) {
    await setting({ longPageCount: long ? 6 : 1 });
    await page.waitForFunction(on => (document.querySelector('main').clientHeight > innerHeight) === on, long);
    const origin = await checkNativeOrigin(page);
    t.diagnostic(`Centered 820px ${long ? 'long' : 'short'} page: native origin (${origin.nativeX}, ${origin.nativeY}), rendered (${origin.actualX}, ${origin.actualY}).`);
  }
  await setting({ singlePageFitWidth: true });
  await page.waitForFunction(() => document.querySelector('canvas').width === 800);
  const restored = await measureInk(page);
  assert.ok(restored.inkWidth > fixed.inkWidth + 90);

  await page.setViewportSize({ width: 2560, height: 900 });
  const controls = page.locator('#jujian-native-reader');
  await controls.locator('#fab').click();
  const widthSelect = controls.locator('#page-width');
  assert.equal(await widthSelect.inputValue(), 'scrolling');
  await widthSelect.selectOption('1800');
  await controls.locator('#close').click();
  for (const [viewportWidth, count] of [[2560, 1], [1400, 1], [2560, 6], [540, 6]]) {
    await page.setViewportSize({ width: viewportWidth, height: 900 });
    await setting({ longPageCount: count });
    const paperWidth = Math.min(1800, viewportWidth);
    await page.waitForFunction(width => document.querySelector('canvas')?.width === width - 140, paperWidth);
    const ink = await measureInk(page);
    assert.equal(ink.columns, 1);
    assert.equal(ink.paperRight - ink.paperLeft, paperWidth);
    assert.equal(ink.paperLeft, (viewportWidth - paperWidth) / 2);
    assert.ok(ink.scrollWidth <= viewportWidth);
    await checkNativeOrigin(page);
    const marked = page.locator('.wr_underline_wrapper');
    await marked.click();
    assert.match(await page.locator('.reviews_panel').innerText(), new RegExp('段落 ' + await marked.getAttribute('data-line') + ' 的想法'));
    await page.getByRole('button', { name: '关闭想法' }).click();
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await setting({ singlePageEnabled: false });
  await page.waitForFunction(() => document.querySelectorAll('.wr_canvasContainer canvas').length === 2);
});

test('the toolbar page width menu keeps saved widths and saves the scrolling mode', browserTest, async t => {
  const page = await openReader(t, { singlePageWidth: 885, singlePageFitWidth: false });
  await page.goto(pathToFileURL(path.join(__dirname, '../src/popup.html')).href);
  const widthSelect = page.locator('#page-width');
  assert.equal(await widthSelect.inputValue(), '885');
  await widthSelect.selectOption('1800');
  const saved = () => page.evaluate(() => chrome.storage.local.get({ singlePageWidth: 0, singlePageFitWidth: true }));
  assert.deepEqual(await saved(), { singlePageWidth: 1800, singlePageFitWidth: false });
  await widthSelect.selectOption('scrolling');
  assert.deepEqual(await saved(), { singlePageWidth: 1800, singlePageFitWidth: true });
});
