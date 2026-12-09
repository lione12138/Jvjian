'use strict';

const jujianFloatingReader = (() => {
  const edgeGap = 12;
  const panelGap = 10;
  const idleMs = 120_000;
  const clamp = (value, max) => Math.max(0, Math.min(value, max));
  const bookStatusText = {
    querying: '查询中',
    disconnected: '未连接微信读书',
    'unsupported-book': '未识别书籍',
    'invalid-key': '请重新连接',
    'permission-required': '请授权接口',
    unavailable: '查询暂不可用',
    'rate-limited': '查询暂不可用',
    incognito: '无痕窗口未启用查询',
  };

  function formatTime(milliseconds) {
    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    const clock = `${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    return minutes < 60 ? clock : `${Math.floor(minutes / 60)}:${clock}`;
  }

  function applyTheme(button, panel, reader, context, followPanelBackground) {
    const reference = reader?.querySelector('.readerChapterContent_container') || reader || document.body;
    const layers = [];
    for (let element = reference; element; element = element.parentElement) {
      const color = getComputedStyle(element).backgroundColor;
      if (color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') layers.push(color);
    }
    context.fillStyle = reader && !reader.closest('.wr_whiteTheme') ? '#262628' : '#f4f5f7';
    context.fillRect(0, 0, 1, 1);
    for (const color of layers.reverse()) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    const [r, g, b] = [red, green, blue].map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const darkText = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179;
    const background = `rgb(${red}, ${green}, ${blue})`;
    const foreground = darkText ? '#000' : '#fff';
    button.style.backgroundColor = background;
    button.style.color = foreground;
    panel.toggleAttribute('data-follow-reader-background', followPanelBackground);
    panel.style.backgroundColor = followPanelBackground ? background : '';
    panel.style.color = followPanelBackground ? foreground : '';
    panel.style.setProperty('--jujian-panel-color-scheme', followPanelBackground ? (darkText ? 'light' : 'dark') : '');
  }

  function connect(button, panel, savePosition) {
    const html = document.documentElement;
    let position = null;
    let drag = null;
    let ignoreClick = false;
    let running = false;
    let timer = null;
    let elapsed = 0;
    let lastTick = 0;
    let activeUntil = 0;
    let bookPath = '';
    let statsEnabled = false;
    let timeMode = 'session';
    let officialStats;
    let officialBook = '';
    let officialRequest = 0;
    let nextOfficialCheck = 0;
    let themeFrame = null;
    let themeReader;
    let followPanelBackground = false;
    let colorContext;

    function refreshTheme() {
      if (themeFrame !== null || button.hidden) return;
      themeFrame = requestAnimationFrame(() => {
        themeFrame = null;
        if (button.hidden) return;
        if (!colorContext) {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          colorContext = canvas.getContext('2d', {willReadFrequently: true});
        }
        if (colorContext) applyTheme(button, panel, themeReader, colorContext, followPanelBackground);
      });
    }
    const themeObserver = new MutationObserver(refreshTheme);

    function positionButton() {
      if (!position || button.hidden) {
        button.style.left = button.style.top = '';
        button.style.right = button.style.bottom = '';
        return;
      }
      const maxX = Math.max(0, html.clientWidth - button.offsetWidth - 2 * edgeGap);
      const maxY = Math.max(0, html.clientHeight - button.offsetHeight - 2 * edgeGap);
      button.style.left = `${edgeGap + maxX * position.x}px`;
      button.style.top = `${edgeGap + maxY * position.y}px`;
      button.style.right = button.style.bottom = 'auto';
    }

    function positionPanel() {
      if (panel.hidden || button.hidden) return;
      const rect = button.getBoundingClientRect();
      const above = rect.top - panelGap - edgeGap;
      const below = html.clientHeight - rect.bottom - panelGap - edgeGap;
      const openAbove = above >= below;
      const left = edgeGap + clamp(rect.right - panel.offsetWidth - edgeGap,
        html.clientWidth - panel.offsetWidth - 2 * edgeGap);
      panel.style.left = `${left}px`;
      panel.style.right = 'auto';
      panel.style.top = openAbove ? 'auto' : `${rect.bottom + panelGap}px`;
      panel.style.bottom = openAbove ? `${html.clientHeight - rect.top + panelGap}px` : 'auto';
      panel.style.maxHeight = `${Math.max(0, openAbove ? above : below)}px`;
    }

    function positionControls() {
      positionButton();
      positionPanel();
    }

    function closePanel() {
      panel.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }

    function updateLabel(text, description) {
      if (button.textContent !== text) {
        button.textContent = text;
        positionControls();
      }
      if (button.getAttribute('aria-label') !== description) button.setAttribute('aria-label', description);
    }

    function accumulate(now) {
      if (running) elapsed += Math.max(0, Math.min(now, activeUntil) - lastTick);
      lastTick = now;
    }

    function resetOfficialStats() {
      officialRequest++;
      officialStats = undefined;
      nextOfficialCheck = 0;
    }

    function refreshOfficialStats(bookId, readerPath) {
      const now = performance.now();
      if (now < nextOfficialCheck || !chrome.runtime?.sendMessage) return;
      nextOfficialCheck = now + 60000;
      const request = ++officialRequest;
      officialStats ??= {status: 'querying'};
      const applyResult = reply => {
        if (request !== officialRequest || readerPath !== window.location.pathname || !statsEnabled || button.hidden) return;
        officialStats = reply ?? {status: 'unavailable'};
        if (document.visibilityState !== 'hidden') updateStats();
      };
      chrome.runtime.sendMessage({type: 'jujian-weread-stats', bookId, readerPath}).then(applyResult,
        () => applyResult({status: 'unavailable'}));
    }

    function updateStats() {
      accumulate(performance.now());
      if (button.hidden) return;
      document.dispatchEvent(new Event('jujian-read-stats'));
      const readerPath = window.location.pathname;
      const bookId = html.dataset.jujianStatsBookId || '';
      const book = `${readerPath}:${bookId}`;
      if (officialBook !== book) {
        officialBook = book;
        resetOfficialStats();
      }
      const localProgress = Number(html.dataset.jujianReadingProgress);
      if (timeMode === 'book' || !Number.isFinite(localProgress)) refreshOfficialStats(bookId, readerPath);
      const progress = Number.isFinite(localProgress) ? localProgress : officialStats?.progress;
      const percent = Number.isFinite(progress) ? `${clamp(progress, 100)}%` : '—';
      button.style.setProperty('--jujian-fab-progress', percent === '—' ? '0%' : percent);
      if (timeMode === 'book') {
        const gatewaySeconds = officialStats?.readingSeconds;
        const pageSeconds = Number(html.dataset.jujianBookReadingSeconds);
        let seconds = gatewaySeconds ?? pageSeconds;
        if (seconds === 0 && pageSeconds > 0) seconds = pageSeconds;
        const available = Number.isFinite(seconds) && (seconds > 0 || (seconds === 0 && !(progress > 0)));
        const time = available ? formatTime(seconds * 1000) : (bookStatusText[officialStats?.status] ?? '暂无数据');
        updateLabel(`${percent} · 累计 ${time}`, `阅读进度 ${percent}，全书累计阅读 ${time}，打开句间设置`);
      } else {
        const time = formatTime(elapsed);
        updateLabel(`${percent} · ${time}`, `阅读进度 ${percent}，本次阅读 ${time}，打开句间设置`);
      }
    }

    function syncTimer() {
      accumulate(performance.now());
      running = statsEnabled && document.visibilityState !== 'hidden';
      if (running) activeUntil = lastTick + idleMs;
      if (timer !== null) clearInterval(timer);
      timer = running ? setInterval(updateStats, 1000) : null;
      if (running) updateStats();
    }

    function markActivity() {
      if (!running) return;
      accumulate(performance.now());
      activeUntil = lastTick + idleMs;
    }

    button.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      ignoreClick = false;
      const rect = button.getBoundingClientRect();
      drag = {id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false};
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      const maxX = Math.max(0, html.clientWidth - button.offsetWidth - 2 * edgeGap);
      const maxY = Math.max(0, html.clientHeight - button.offsetHeight - 2 * edgeGap);
      position = {
        x: maxX ? clamp(drag.left + dx - edgeGap, maxX) / maxX : 0,
        y: maxY ? clamp(drag.top + dy - edgeGap, maxY) / maxY : 0,
      };
      positionControls();
    });
    function finishDrag(event) {
      if (drag?.id !== event.pointerId) return;
      ignoreClick = drag.moved;
      drag = null;
      if (ignoreClick) savePosition(position);
    }
    button.addEventListener('pointerup', finishDrag);
    button.addEventListener('pointercancel', finishDrag);
    button.addEventListener('lostpointercapture', finishDrag);
    button.addEventListener('click', event => {
      if (ignoreClick && event.detail !== 0) {
        ignoreClick = false;
        return;
      }
      panel.hidden = !panel.hidden;
      button.setAttribute('aria-expanded', String(!panel.hidden));
      positionPanel();
    });
    document.addEventListener('visibilitychange', () => { if (statsEnabled) syncTimer(); });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.wereadConnectionRevision) return;
      resetOfficialStats();
      if (running && !button.hidden) updateStats();
    });
    for (const event of ['pointerdown', 'pointermove', 'keyup']) {
      document.addEventListener(event, markActivity, {passive: true});
    }
    window.addEventListener('scroll', markActivity, {passive: true});

    return {
      closePanel,
      render(settings, reader, active, defaultLabel, panelFollowsBackground) {
        const wasHidden = button.hidden;
        button.hidden = settings.floatingHidden;
        if (button.hidden) closePanel();
        if (!drag?.moved) position = settings.floatingPosition;
        followPanelBackground = panelFollowsBackground;
        if (reader !== themeReader) {
          themeReader = reader;
          themeObserver.disconnect();
          for (let element = reader || document.body; element; element = element.parentElement) {
            themeObserver.observe(element, {attributes: true, attributeFilter: ['class', 'style']});
          }
        }
        const showStats = active && settings.floatingStats;
        if (showStats) {
          const path = window.location.pathname;
          if (path !== bookPath) {
            elapsed = 0;
            if (running) lastTick = performance.now();
            bookPath = path;
          }
        }
        const changed = showStats !== statsEnabled;
        const timeModeChanged = timeMode !== settings.floatingTimeMode;
        timeMode = settings.floatingTimeMode;
        statsEnabled = showStats;
        html.classList.toggle('jujian-live-stats', showStats && !button.hidden);
        if (changed && !showStats) button.style.removeProperty('--jujian-fab-progress');
        if (!showStats) updateLabel(defaultLabel, '打开句间设置');
        if ((changed || wasHidden !== button.hidden) && (!showStats || button.hidden)) {
          resetOfficialStats();
          document.dispatchEvent(new Event('jujian-read-stats'));
        }
        if (changed) syncTimer();
        else if (showStats && !button.hidden && (wasHidden || timeModeChanged)) updateStats();
        if (!button.hidden) {
          refreshTheme();
          positionControls();
        }
      },
    };
  }

  return {connect};
})();
