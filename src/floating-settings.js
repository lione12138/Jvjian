'use strict';

const jujianFloatingSettings = (() => {
  const defaults = {
    floatingHidden: false,
    floatingPosition: null,
    floatingStats: false,
    floatingTimeMode: 'session',
  };
  const markup = `<details class="jujian-floating-settings">
    <summary>悬浮按钮</summary>
    <label>显示实时阅读统计<input id="floating-stats" type="checkbox" style="width:auto"></label>
    <label hidden><span id="floating-time-label">阅读时长</span><select id="floating-time-mode" aria-labelledby="floating-time-label">
      <option value="session">本次阅读</option>
      <option value="book">全书累计</option>
    </select></label>
    <p id="floating-book-hint" class="hint" hidden>全书累计显示微信读书已记录的时长。可在浏览器工具栏的句间设置中连接微信读书。</p>
    <p class="hint">拖动按钮可移动位置。</p>
    <button id="floating-reset" type="button">恢复默认位置</button>
  </details>`;

  function normalize(values) {
    const position = values.floatingPosition;
    const validPosition = position && [position.x, position.y].every(value =>
      Number.isFinite(value) && value >= 0 && value <= 1);
    return {
      floatingHidden: values.floatingHidden === true,
      floatingPosition: validPosition ? {x: position.x, y: position.y} : null,
      floatingStats: values.floatingStats === true,
      floatingTimeMode: values.floatingTimeMode === 'book' ? 'book' : defaults.floatingTimeMode,
    };
  }

  function connect(root, save) {
    const visibility = root.getElementById('floating-visibility');
    const stats = root.getElementById('floating-stats');
    const timeMode = root.getElementById('floating-time-mode');
    const bookHint = root.getElementById('floating-book-hint');
    const reset = root.getElementById('floating-reset');
    let settings = defaults;
    visibility.addEventListener('click', () => save({floatingHidden: !settings.floatingHidden}));
    stats.addEventListener('change', () => save({floatingStats: stats.checked}));
    timeMode.addEventListener('change', () => save({floatingTimeMode: timeMode.value}));
    reset.addEventListener('click', () => save({floatingPosition: null}));
    return values => {
      settings = values;
      visibility.textContent = settings.floatingHidden ? '显示' : '隐藏';
      visibility.title = settings.floatingHidden ? '显示悬浮按钮' : '隐藏悬浮按钮';
      stats.checked = settings.floatingStats;
      timeMode.value = settings.floatingTimeMode;
      timeMode.parentElement.hidden = !settings.floatingStats;
      bookHint.hidden = !settings.floatingStats || settings.floatingTimeMode !== 'book';
      reset.disabled = !settings.floatingPosition;
    };
  }

  return {defaults, markup, normalize, connect};
})();
