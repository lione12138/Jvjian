const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptPath = path.join(__dirname, '../src/reading-progress.js');

function textObject(offset, y, text = `文字位置 ${offset}。继续向下阅读当前这一段内容。`, chapterUid = 1) {
  return {
    chapterUid,
    text,
    rect: {x: 70, y, w: 300, h: 30},
    getOffset() { return offset; },
    isTextOrCanvasType() { return true; },
  };
}

function harness({active = true, ready = true, install = true} = {}) {
  const classes = new Set(active ? ['jujian-single-page', 'jujian-long-page'] : []);
  const observers = [];
  const frames = new Map();
  const listeners = new Map();
  let nextFrame = 0;
  let scrollY = 0;
  let connectedRoot;
  let nativeCalls = 0;
  let nativeValue;
  let objects = [0, 200, 400, 600, 800].map((y, index) => textObject(index * 100 + 100, y));
  let pages = [{pageIdx: 0, chapterUid: 1, contents: objects}];

  const container = {
    getBoundingClientRect() {
      return {top: 72 - scrollY, left: 100, width: 1000, height: 2400, bottom: 2472 - scrollY};
    },
    getClientRects() { return [this.getBoundingClientRect()]; },
  };
  const native = function(options) {
    nativeCalls++;
    if (nativeValue !== undefined) return nativeValue;
    return {
      offset: 100,
      content: options?.computeSummary === false ? '' : 'native-summary',
      progress: 10,
      nativeField: 'preserved',
    };
  };
  const reader = {
    $options: {name: 'HorizontalReader'},
    $refs: {renderTargetContainer: container},
    $children: [],
    $parent: null,
    _isDestroyed: false,
    isSinglePage: true,
    leftRenderPageIdx: 0,
    currentChapterUid: 1,
    currentChapter: {chapterUid: 1, chapterIdx: 1, wordCount: 1000},
    chapterInfos: [{chapterUid: 1, wordCount: 1000}],
    bookInfo: {totalWords: 1000},
    isNeedPay: false,
    computeProgressData: native,
    getCurrentDisplayRenderContents() { return objects; },
    getCurrentChapterPages() { return pages; },
    computePrevChaptersWordCount() { return 0; },
  };
  const root = {
    __vue__: ready ? reader : null,
    isConnected: true,
    nodeType: 1,
    children: [],
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains(node) { return node === root || node === container; },
    getBoundingClientRect() { return {top: 0, bottom: 2400, width: 1400, height: 2400}; },
  };
  reader.$el = root;
  connectedRoot = root;
  const document = {
    hidden: false,
    visibilityState: 'visible',
    documentElement: {
      dataset: {},
      clientHeight: 760,
      clientWidth: 1400,
      classList: {
        contains(name) { return classes.has(name); },
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
      },
      querySelector(selector) { return document.querySelector(selector); },
    },
    body: {querySelector() { return connectedRoot; }},
    querySelector(selector) {
      if (selector === '.wr_horizontalReader') return connectedRoot;
      if (selector === '.renderTargetContainer') return container;
      return null;
    },
    querySelectorAll(selector) {
      return selector === '.wr_horizontalReader' && connectedRoot ? [connectedRoot] : [];
    },
    addEventListener(type, listener) { listeners.set(`document:${type}`, listener); },
    dispatchEvent(event) {
      listeners.get(`document:${event.type}`)?.(event);
      return true;
    },
  };
  const window = {
    location: {pathname: ''},
    innerHeight: 760,
    innerWidth: 1400,
    get scrollY() { return scrollY; },
    get pageYOffset() { return scrollY; },
    addEventListener(type, listener) { listeners.set(`window:${type}`, listener); },
  };
  const context = {
    window, document, console,
    Event: class { constructor(type) { this.type = type; } },
    getComputedStyle() { return {getPropertyValue() { return '72px'; }}; },
    requestAnimationFrame(callback) {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    MutationObserver: class {
      constructor(callback) { observers.push(callback); }
      observe() {}
      disconnect() {}
    },
    fetch() { throw new Error('Progress integration must use the native reporting path'); },
  };
  window.requestAnimationFrame = context.requestAnimationFrame;
  window.cancelAnimationFrame = context.cancelAnimationFrame;
  vm.createContext(context);
  if (install) vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), context, {filename: scriptPath});

  function flush() {
    let turns = 0;
    while (frames.size) {
      assert.ok(++turns < 12, 'component discovery must settle');
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(callback => callback());
    }
  }
  function notify() {
    observers.forEach(callback => callback([{target: document.documentElement, type: 'attributes', attributeName: 'class'}]));
    flush();
  }
  flush();
  return {
    reader, root, document, window, classes, native, notify, flush,
    get nativeCalls() { return nativeCalls; },
    set nativeValue(value) { nativeValue = value; },
    set objects(value) { objects = value; pages[0].contents = value; },
    get objects() { return objects; },
    set pages(value) { pages = value; },
    get pages() { return pages; },
    scrollTo(y) { scrollY = y; listeners.get('window:scroll')?.({type: 'scroll'}); flush(); },
    attachReader(value) { root.__vue__ = value; notify(); },
    replaceRoot(value) { connectedRoot = value; notify(); },
    readStats() {
      vm.runInContext("document.dispatchEvent(new Event('jujian-read-stats'))", context);
      return document.documentElement.dataset.jujianReadingProgress;
    },
    reloadScript() { vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), context, {filename: scriptPath}); flush(); },
  };
}

test('real long-page scrolling updates native progress to visible text without creating time reports', () => {
  const page = harness();
  const first = page.reader.computeProgressData();
  assert.equal(first.offset, 100);
  assert.equal(first.nativeField, 'preserved');
  page.scrollTo(400);
  const middle = page.reader.computeProgressData();
  assert.equal(middle.offset, 300);
  assert.equal(middle.content, page.objects[2].text.slice(0, 20));
  assert.ok(middle.progress > first.progress);
  assert.equal(middle.nativeField, 'preserved');
  assert.equal(page.nativeCalls, 2, 'each native calculation must be called once');
  assert.deepEqual(JSON.parse(JSON.stringify(page.reader.computeProgressData())), JSON.parse(JSON.stringify(middle)),
    'a stationary page must keep the same real progress');
});

test('disabled, single-page and hidden reading use the original native result', () => {
  const page = harness();
  page.scrollTo(400);
  page.document.hidden = true;
  page.document.visibilityState = 'hidden';
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
  page.document.hidden = false;
  page.document.visibilityState = 'visible';
  page.classes.delete('jujian-long-page');
  page.notify();
  assert.equal(page.reader.computeProgressData, page.native);
  assert.equal(page.reader.computeProgressData().offset, 100);
  page.classes.add('jujian-long-page');
  page.notify();
  page.reader.isSinglePage = false;
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
});

test('empty layout, native null and incompatible geometry fall back without inventing progress', () => {
  const page = harness();
  const initialObjects = page.objects;
  page.objects = [];
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
  page.objects = initialObjects;
  page.nativeValue = null;
  assert.equal(page.reader.computeProgressData(), null);
  page.nativeValue = undefined;
  page.reader.$refs.renderTargetContainer.getBoundingClientRect = () => ({top: NaN, bottom: NaN});
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
});

test('the selected chapter page excludes stale right-page objects and follows chapter changes', () => {
  const page = harness();
  const stale = textObject(9999, 400, '旧右页内容', 2);
  const current = page.objects;
  page.reader.getCurrentDisplayRenderContents = () => [...current, stale];
  page.scrollTo(400);
  assert.equal(page.reader.computeProgressData().offset, 300);
  const nextChapter = [textObject(20, 0, '下一章开头', 2), textObject(120, 400, '下一章正在阅读的内容', 2)];
  page.pages = [{pageIdx: 1, chapterUid: 2, contents: nextChapter}];
  page.reader.currentChapterUid = 2;
  page.reader.currentChapter = {chapterUid: 2, chapterIdx: 2, wordCount: 1000};
  page.reader.chapterInfos.push({chapterUid: 2, wordCount: 1000});
  page.reader.leftRenderPageIdx = 1;
  page.reader.computePrevChaptersWordCount = () => 1000;
  page.reader.bookInfo.totalWords = 2000;
  const result = page.reader.computeProgressData();
  assert.equal(result.offset, 120);
  assert.ok(result.progress >= 50 && result.progress <= 100);
});

test('native computation options preserve summary and percentage suppression', () => {
  const page = harness();
  page.scrollTo(400);
  const result = page.reader.computeProgressData({computeSummary: false, computeProgress: false});
  assert.equal(result.offset, 300);
  assert.equal(result.content, '');
  assert.equal(result.progress, 10);
});

test('late component discovery, repeated mounting and restoration never stack wrappers', () => {
  const page = harness({ready: false});
  assert.equal(page.reader.computeProgressData, page.native);
  page.attachReader(page.reader);
  page.scrollTo(400);
  assert.equal(page.reader.computeProgressData().offset, 300);
  const calls = page.nativeCalls;
  page.notify();
  page.notify();
  page.reader.computeProgressData();
  assert.equal(page.nativeCalls, calls + 1);
  page.root.isConnected = false;
  page.replaceRoot(null);
  assert.equal(page.reader.computeProgressData, page.native);
  page.root.isConnected = true;
  page.replaceRoot(page.root);
  assert.equal(page.reader.computeProgressData().offset, 300);
  page.classes.delete('jujian-single-page');
  page.notify();
  assert.equal(page.reader.computeProgressData, page.native);
});

test('the native duplicate-progress gate keeps accepting genuine scrolling after the integration', () => {
  function session(install) {
    const page = harness({install});
    page.objects = Array.from({length: 30}, (_,index) => textObject(index * 100, index * 60));
    let previous = null;
    let duplicates = 0;
    let previousReport = 0;
    let accepted = 0;
    const pending = [];
    for (let tick = 1; tick <= 10; tick++) {
      const time = tick * 30;
      page.scrollTo(tick * 60);
      const progress = JSON.stringify(page.reader.computeProgressData());
      duplicates = progress === previous ? duplicates + 1 : 0;
      previous = progress;
      // This is the duplicate-progress decision in the native store action.
      if (duplicates > 4) continue;
      const elapsed = time - previousReport;
      pending.push(elapsed);
      accepted += elapsed;
      previousReport = time;
    }
    return {accepted, pending};
  }
  assert.equal(session(false).pending.length, 5, 'the old long sheet stops sending after repeated native page offsets');
  const fixed = session(true);
  assert.equal(fixed.pending.length, 10);
  assert.equal(fixed.accepted, 300, 'only the elapsed time from the native timer is accepted');
  assert.deepEqual(fixed.pending, Array(10).fill(30));
});

test('reinjection preserves the installed wrapper and native exceptions propagate', () => {
  const page = harness();
  const firstWrapper = page.reader.computeProgressData;
  page.reloadScript();
  assert.equal(page.reader.computeProgressData, firstWrapper);
  page.reader.getCurrentChapterPages = () => { throw new Error('layout in transition'); };
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
  const replacement = () => { throw new Error('native error'); };
  page.reader.computeProgressData = replacement;
  page.notify();
  assert.throws(() => page.reader.computeProgressData(), /native error/);
  page.classes.clear();
  page.notify();
  assert.equal(page.reader.computeProgressData, replacement, 'restoration must retain a later native replacement');
});

test('images and page boundaries cannot select text below the visible viewport', () => {
  const page = harness();
  const image = {
    rect: {x: 70, y: 0, w: 300, h: 1200},
    isTextOrCanvasType() { return false; },
  };
  page.objects = [image, textObject(1200, 1200)];
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
  page.objects = [textObject(100, 0), textObject(200, 500), textObject(300, 1400)];
  page.scrollTo(450);
  assert.equal(page.reader.computeProgressData().offset, 200, 'the next offscreen line must not replace the visible line');
  page.scrollTo(2500);
  assert.equal(page.reader.computeProgressData().content, 'native-summary', 'a wholly offscreen container must fall back');
});

test('an image-only viewport falls back when all text lies outside the visible area', () => {
  const page = harness();
  const image = {
    rect: {x: 70, y: 500, w: 300, h: 1500},
    isTextOrCanvasType() { return false; },
  };
  page.objects = [textObject(100, 0), textObject(200, 200), image, textObject(300, 2200)];
  page.scrollTo(600);
  assert.equal(page.reader.computeProgressData().content, 'native-summary');
});

test('partial chapter metadata uses the full book word count for the reading percentage', () => {
  const page = harness();
  page.reader.chapterInfos = [{chapterUid: 1, wordCount: 1000}];
  page.reader.bookInfo.totalWords = 10000;
  page.reader.computePrevChaptersWordCount = () => 1000;
  page.scrollTo(400);
  const result = page.reader.computeProgressData();
  assert.equal(result.offset, 300);
  assert.equal(result.progress, 14, 'full-book progress must not be inflated by a partial chapter list');
});

test('the statistics event synchronously publishes full-book progress from visible long-page text', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  page.reader.bookInfo.totalWords = 10000;
  page.reader.computePrevChaptersWordCount = () => 1000;
  assert.equal(page.readStats(), '10');
  page.scrollTo(400);
  const before = page.nativeCalls;
  assert.equal(page.readStats(), '14');
  assert.equal(page.nativeCalls, before + 1, 'statistics compute locally once without invoking the reporting loop');
  page.reloadScript();
  const afterReload = page.nativeCalls;
  assert.equal(page.readStats(), '14');
  assert.equal(page.nativeCalls, afterReload + 1, 'reinjection must not add duplicate event listeners');
});

test('single-page statistics use visible text without installing a timer-progress wrapper', () => {
  const page = harness();
  page.classes.delete('jujian-long-page');
  page.classes.add('jujian-live-stats');
  page.notify();
  assert.equal(page.reader.computeProgressData, page.native);
  page.scrollTo(400);
  assert.equal(page.readStats(), '40');
  assert.equal(page.reader.computeProgressData, page.native);
});

test('statistics clear stale values when disabled or the reader cannot provide a valid percentage', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  assert.equal(page.readStats(), '0');
  page.classes.delete('jujian-live-stats');
  assert.equal(page.readStats(), undefined);
  page.classes.add('jujian-live-stats');
  page.nativeValue = null;
  assert.equal(page.readStats(), undefined);
  page.nativeValue = {offset: NaN, progress: NaN};
  assert.equal(page.readStats(), undefined);
  page.nativeValue = {offset: NaN, progress: 101};
  assert.equal(page.readStats(), undefined);
  page.nativeValue = {offset: NaN, progress: 100};
  assert.equal(page.readStats(), '100', 'an available native percentage remains usable when text geometry is unavailable');
  page.reader._isDestroyed = true;
  assert.equal(page.readStats(), undefined);
  page.reader._isDestroyed = false;
  page.reader.computeProgressData = () => { throw new Error('reader not ready'); };
  page.notify();
  assert.equal(page.readStats(), undefined);
  page.classes.delete('jujian-single-page');
  assert.equal(page.readStats(), undefined);
});

function installBookState(page, {bookId = 'current-book', progress = 42, readingTime = 3661} = {}) {
  page.reader.bookId = bookId;
  const state = {
    bookId,
    progress: {bookId, book: {progress, readingTime}},
  };
  page.reader.$store = {state: {reader: state}};
  return state;
}

test('statistics fall back to matched native book state when rendering progress is unavailable', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  page.nativeValue = null;
  const state = installBookState(page);
  assert.equal(page.readStats(), '42');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '3661');
  state.progress.book.progress = 0;
  state.progress.book.readingTime = '0';
  assert.equal(page.readStats(), '0', 'zero is a valid beginning-of-book progress');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '0');
  state.progress.book.progress = '42.5';
  state.progress.book.readingTime = '3661';
  assert.equal(page.readStats(), '42.5');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '3661');
});

test('statistics can discover the reader underneath a Vue shell without broadening the timer patch', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  installBookState(page);
  page.reader.$options.name = 'NewHorizontalReader';
  const shell = {$options: {name: 'ReaderShell'}, $children: [page.reader], $el: page.root};
  page.attachReader(shell);
  assert.equal(page.reader.computeProgressData, page.native, 'the timing wrapper retains its strict component matching');
  page.scrollTo(400);
  assert.equal(page.readStats(), '40');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '3661');
});

test('statistics can read a rendering-node Vue store when the outer element has no Vue instance', () => {
  const page = harness({ready: false});
  page.classes.add('jujian-live-stats');
  installBookState(page);
  page.nativeValue = null;
  page.root.querySelectorAll = () => [{__vue__: page.reader}];
  assert.equal(page.readStats(), '42');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '3661');
});

test('statistics identify the current book from supported WeRead URLs without Vue or server state', () => {
  const page = harness({ready: false});
  page.classes.add('jujian-live-stats');
  const cases = [
    ['fa3322105ca0ecfa382cac6', '827628'],
    ['b2632d7058c218b269e80c0kc51323901dc51ce410c121b', '573976'],
    ['aa432010775bcd15g031411adkc51323901dc51ce410c121b', '123456789321'],
    ['e2142f40c43425f313031d01', 'CB_101'],
    ['b2632d7ff8c218b269e80c0', undefined],
    ['fa3322105ca0ecfa382cac6kunknown-chapter', undefined],
  ];
  for (const [token, bookId] of cases) {
    page.window.location.pathname = `/web/reader/${token}`;
    page.readStats();
    assert.equal(page.document.documentElement.dataset.jujianStatsBookId, bookId, token);
  }
  page.classes.delete('jujian-live-stats');
  page.window.location.pathname = '/web/reader/fa3322105ca0ecfa382cac6';
  page.readStats();
  assert.equal(page.document.documentElement.dataset.jujianStatsBookId, undefined);
});

test('statistics use the native initial time only for the current book', () => {
  const page = harness({ready: false});
  page.classes.add('jujian-live-stats');
  page.window.location.pathname = '/web/reader/fa3322105ca0ecfa382cac6';
  page.window.__INITIAL_STATE__ = {reader: {
    bookId: '827628', progress: {bookId: '827628', book: {readingTime: 1234, recordReadingTime: 0}},
  }};
  page.readStats();
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '1234');
  page.window.location.pathname = '/web/reader/b2632d7058c218b269e80c0';
  page.readStats();
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, undefined);
});

test('statistics preserve numeric-string native progress and use the same book for cumulative seconds', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  page.nativeValue = {offset: NaN, progress: '24.5'};
  installBookState(page, {readingTime: '1234.5'});
  assert.equal(page.readStats(), '24.5');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '1234.5');
});

test('changing books cannot publish the previous book progress or cumulative time', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  page.nativeValue = null;
  const state = installBookState(page);
  assert.equal(page.readStats(), '42');
  page.reader.bookId = 'next-book';
  state.bookId = 'next-book';
  assert.equal(page.readStats(), undefined);
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, undefined);
  state.progress = {bookId: 'next-book', book: {progress: 12, readingTime: 120}};
  state.lastProgressPayload = {progress: 42};
  assert.equal(page.readStats(), '12');
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, '120');
  page.classes.delete('jujian-live-stats');
  assert.equal(page.readStats(), undefined);
  assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, undefined);
});

test('invalid native statistics are unavailable rather than converted to zero', () => {
  const page = harness();
  page.classes.add('jujian-live-stats');
  page.nativeValue = null;
  const state = installBookState(page);
  for (const value of [null, undefined, '', '  ', false, NaN, Infinity, '-2', 'Infinity']) {
    state.progress.book.progress = value;
    state.progress.book.readingTime = value;
    assert.equal(page.readStats(), undefined);
    assert.equal(page.document.documentElement.dataset.jujianBookReadingSeconds, undefined);
  }
});
