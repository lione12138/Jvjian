/* Run in the page world so the native reader can report the visible text. */
(() => {
  'use strict';

  const installation = Symbol.for('jujian.reading-progress');
  if (document[installation]) return;
  document[installation] = true;

  let attached = null;
  let pendingFrame = 0;

  function longPageEnabled() {
    return document.documentElement.classList.contains('jujian-single-page') &&
      document.documentElement.classList.contains('jujian-long-page');
  }

  function findReader(root) {
    for (let reader = root?.__vue__; reader; reader = reader.$parent) {
      if (reader.$options?.name === 'HorizontalReader' &&
          typeof reader.computeProgressData === 'function' &&
          typeof reader.getCurrentChapterPages === 'function') return reader;
    }
    return null;
  }

  function statsComponents(root) {
    if (!root) return [];
    const components = [];
    const pending = [findReader(root), root.__vue__];
    for (const element of root.querySelectorAll('.readerChapterContent, .renderTargetContainer')) {
      pending.push(element.__vue__);
    }
    const seen = new Set();
    for (let index = 0; index < pending.length && seen.size < 250; index++) {
      const component = pending[index];
      if (!component || seen.has(component) || component._isDestroyed) continue;
      seen.add(component);
      if (component.$el && component.$el !== root && !root.contains(component.$el)) continue;
      components.push(component);
      if (Array.isArray(component.$children)) pending.push(...component.$children);
    }
    return components;
  }

  function numberValue(value) {
    if (typeof value === 'string') {
      if (!/^\d+(?:\.\d+)?$/.test(value.trim())) return undefined;
      value = Number(value);
    }
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  function percentValue(value) {
    const number = numberValue(value);
    return number !== undefined && number <= 100 ? number : undefined;
  }

  function bookProgress(state, bookId) {
    if (bookId === undefined || bookId === null || bookId === '' ||
        (state?.bookId !== undefined && String(state.bookId) !== String(bookId))) return null;
    const snapshot = state?.progress;
    if (!snapshot || snapshot.bookId === undefined || String(snapshot.bookId) !== String(bookId)) return null;
    return snapshot.book;
  }

  function decodeReaderToken(token) {
    if (token.length < 23 || token.length > 212 || !/^[\da-f]{3}[34]2[\da-f]{2}[\da-fg]+[\da-f]{3}$/.test(token)) return;
    const numeric = token[3] === '3';
    const payload = token.slice(7, -3);
    let value = '';
    let start = 0;
    // The reader URL encodes IDs as length-prefixed hex chunks. Its last
    // three characters are a trailer, with hex padding on shorter payloads.
    for (;;) {
      const prefix = payload.slice(start, start + 2);
      if (!/^[\da-f]{2}$/.test(prefix)) return;
      const length = Number.parseInt(prefix, 16);
      const end = start + 2 + length;
      const chunk = payload.slice(start + 2, end);
      if (!length || chunk.length !== length || !/^[\da-f]+$/.test(chunk)) return;
      if (numeric) {
        if (length > 8) return;
        const digits = Number.parseInt(chunk, 16);
        if (digits > 999999999) return;
        value += String(digits);
      } else {
        if (length % 2 || start !== 0) return;
        for (let offset = 0; offset < length; offset += 2) {
          value += String.fromCharCode(Number.parseInt(chunk.slice(offset, offset + 2), 16));
        }
      }
      if (payload[end] === 'g') {
        start = end + 1;
        continue;
      }
      if (!/^[\da-f]*$/.test(payload.slice(end)) || Math.max(20, end + 7) !== token.length - 3) return;
      return /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? value : undefined;
    }
  }

  function readerBookId(components) {
    const route = /^\/web\/reader\/([^/]+)\/?$/.exec(window.location?.pathname || '')?.[1];
    if (!route) return;
    const baseInfoId = value => value.replace(/^([\da-g]+)k[\da-g]+$/, '$1');
    const stores = components.map(component => component.$store?.state).filter(Boolean);
    stores.push(window.__INITIAL_STATE__);
    for (const state of stores) {
      const reader = state?.reader;
      const infoId = reader?.infoId || state?.route?.params?.infoId;
      // A chapter suffix can change without navigating away from the book.
      if (typeof infoId !== 'string' || baseInfoId(infoId) !== baseInfoId(route)) continue;
      const bookId = String(reader?.bookId ?? '');
      if (/^[a-zA-Z0-9_-]{1,100}$/.test(bookId)) return bookId;
    }
    const [book, chapter, extra] = route.split('k', 3);
    if (extra !== undefined || (chapter !== undefined && !decodeReaderToken(chapter))) return;
    return decodeReaderToken(book);
  }

  function visibleProgress(reader, baseline, options, includeSinglePage = false) {
    const layoutEnabled = includeSinglePage ?
      document.documentElement.classList.contains('jujian-single-page') : longPageEnabled();
    if (!layoutEnabled || document.visibilityState === 'hidden' ||
        reader.isSinglePage !== true || reader.isNeedPay || reader.showCoverPage ||
        reader.showCoverBackPage || reader.isShowRenderTarget === false ||
        !baseline || !Number.isFinite(baseline.offset)) return baseline;

    const container = reader.$refs?.renderTargetContainer;
    const bounds = container?.getBoundingClientRect();
    const viewportHeight = document.documentElement.clientHeight;
    if (!bounds || !Number.isFinite(bounds.top) || !Number.isFinite(bounds.bottom) ||
        !(bounds.height > 0) || bounds.top >= viewportHeight || bounds.bottom <= 0) return baseline;

    const pages = reader.getCurrentChapterPages();
    if (!Array.isArray(pages)) return baseline;
    const pageIndex = pages.findIndex(page => page.pageIdx === reader.leftRenderPageIdx);
    const page = pages[pageIndex];
    if (!page || page.chapterUid !== reader.currentChapterUid ||
        page.chapterUid !== reader.currentChapter?.chapterUid || !Array.isArray(page.contents)) return baseline;

    // Match the native scrolling reader's 72px reading inset. The render
    // objects use coordinates relative to this container, including in a mini window.
    const readingY = Math.max(0, 72 - bounds.top);
    const visibleTop = Math.max(0, -bounds.top);
    const visibleBottom = Math.min(bounds.height, viewportHeight - bounds.top);
    let selectedIndex = -1;
    for (let index = 0; index < page.contents.length; index++) {
      const object = page.contents[index];
      if (!object?.isTextOrCanvasType?.() || !object.text || !Number.isFinite(object.rect?.y)) continue;
      if (object.rect.y >= visibleBottom) break;
      const height = object.rect.height ?? object.rect.h;
      if (!Number.isFinite(height) || height <= 0 || object.rect.y + height <= visibleTop) continue;
      selectedIndex = index;
      if (object.rect.y >= readingY) break;
    }
    if (selectedIndex < 0) return baseline;
    const selected = page.contents[selectedIndex];
    const offset = selected.getOffset();
    if (!Number.isFinite(offset) || offset < 0) return baseline;

    const result = {...baseline, offset};
    if (options.computeSummary !== false) {
      let summary = '';
      for (let index = selectedIndex; index < page.contents.length && summary.length < 20; index++) {
        summary += page.contents[index].text || '';
      }
      result.content = summary.slice(0, 20);
    }
    if (options.computeProgress !== false && typeof reader.computePrevChaptersWordCount === 'function') {
      const bookWords = reader.bookInfo?.totalWords;
      const totalWords = Number.isFinite(bookWords) && bookWords > 0 ? bookWords :
        reader.chapterInfos?.reduce((total, chapter) => total + chapter.wordCount, 0);
      const chapterWords = reader.currentChapter.wordCount;
      const previousWords = reader.computePrevChaptersWordCount();
      let objectCount = 0;
      let precedingCount = 0;
      for (let index = 0; index < pages.length; index++) {
        if (!Array.isArray(pages[index].contents)) return baseline;
        objectCount += pages[index].contents.length;
        if (index < pageIndex) precedingCount += pages[index].contents.length;
      }
      if (Number.isFinite(totalWords) && totalWords > 0 && Number.isFinite(chapterWords) &&
          chapterWords >= 0 && Number.isFinite(previousWords) && previousWords >= 0 && objectCount > 0) {
        const chapterFraction = (precedingCount + selectedIndex) / objectCount;
        const readWords = previousWords + Math.floor(chapterFraction * chapterWords);
        result.progress = Math.max(0, Math.min(100, Math.floor(100 * readWords / totalWords)));
      }
    }
    return result;
  }

  function detach() {
    if (!attached) return;
    const {reader, original, wrapped} = attached;
    if (reader.computeProgressData === wrapped) reader.computeProgressData = original;
    attached = null;
  }

  function connect() {
    pendingFrame = 0;
    const root = document.querySelector('.wr_horizontalReader');
    const reader = longPageEnabled() ? findReader(root) : null;
    if (attached?.reader === reader && reader?.computeProgressData === attached?.wrapped) return;
    detach();
    if (!reader) return;

    const original = reader.computeProgressData;
    const wrapped = function(...args) {
      const baseline = Reflect.apply(original, this, args);
      if (this !== reader || reader._isDestroyed) return baseline;
      try {
        return visibleProgress(reader, baseline, args[0] || {});
      } catch {
        // A reader update or an unfinished layout should retain native behavior.
        return baseline;
      }
    };
    reader.computeProgressData = wrapped;
    attached = {reader, original, wrapped};
  }

  function scheduleConnect() {
    if (!pendingFrame) pendingFrame = requestAnimationFrame(connect);
  }

  document.addEventListener('jujian-read-stats', () => {
    const root = document.documentElement;
    let progress;
    let readingSeconds;
    let bookId;
    if (root.classList.contains('jujian-live-stats') && root.classList.contains('jujian-single-page')) {
      const components = statsComponents(document.querySelector('.wr_horizontalReader'));
      bookId = readerBookId(components);
      const readers = components.filter(component => typeof component.computeProgressData === 'function' &&
        typeof component.getCurrentChapterPages === 'function');
      const reader = readers.find(component => component.$options?.name === 'HorizontalReader') ?? readers[0];
      if (reader) {
        try {
          const compute = attached?.reader === reader ? attached.original : reader.computeProgressData;
          const options = {computeSummary: false, computeProgress: true};
          const baseline = Reflect.apply(compute, reader, [options]);
          progress = percentValue(visibleProgress(reader, baseline, options, true)?.progress);
        } catch {
          // Statistics stay unavailable while the native reader is loading.
        }
      }
      const expectedBookId = bookId ?? reader?.bookId;
      for (const component of components) {
        // The latest report payload carries no book ID and may survive a book switch.
        const state = component.$store?.state?.reader;
        const candidate = component.bookId ?? state?.bookId;
        if (expectedBookId !== undefined && candidate !== undefined && String(expectedBookId) !== String(candidate)) continue;
        const book = bookProgress(state, expectedBookId ?? candidate);
        if (!book) continue;
        progress ??= percentValue(book.progress);
        readingSeconds ??= numberValue(book.readingTime);
        if (progress !== undefined && readingSeconds !== undefined) break;
      }
      if (readingSeconds === undefined && bookId !== undefined) {
        const initialBook = bookProgress(window.__INITIAL_STATE__?.reader, bookId);
        readingSeconds = numberValue(initialBook?.readingTime);
      }
    }
    if (progress !== undefined) {
      root.dataset.jujianReadingProgress = String(progress);
    } else {
      delete root.dataset.jujianReadingProgress;
    }
    if (readingSeconds !== undefined) {
      root.dataset.jujianBookReadingSeconds = String(readingSeconds);
    } else {
      delete root.dataset.jujianBookReadingSeconds;
    }
    if (bookId !== undefined) root.dataset.jujianStatsBookId = bookId;
    else delete root.dataset.jujianStatsBookId;
  });

  new MutationObserver(scheduleConnect).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
    childList: true,
    subtree: true,
  });
  scheduleConnect();
})();
