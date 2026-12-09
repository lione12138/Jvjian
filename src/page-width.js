'use strict';

const jujianPageWidth = (() => {
  const minimum = 680;
  const maximum = 1800;
  const defaults = { singlePageWidth: 900, singlePageFitWidth: true };
  const fixedWidths = [
    ...Array.from({ length: 15 }, (_, index) => minimum + index * 20),
    ...Array.from({ length: 9 }, (_, index) => 1000 + index * 100),
  ];

  function fromSettings(settings) {
    const width = Number(settings.singlePageWidth) || defaults.singlePageWidth;
    return {
      singlePageWidth: Math.max(minimum, Math.min(maximum, width)),
      singlePageFitWidth: settings.singlePageFitWidth !== false,
    };
  }

  function changes(value) {
    if (value === 'scrolling') return { singlePageFitWidth: true };
    return fromSettings({ singlePageWidth: value, singlePageFitWidth: false });
  }

  function updateSelect(select, { singlePageWidth, singlePageFitWidth }) {
    const widths = [...new Set([...fixedWidths, singlePageWidth])].sort((a, b) => a - b);
    select.innerHTML = '<option value="scrolling">滚动模式</option>' +
      widths.map(width => `<option value="${width}">${width} px</option>`).join('');
    select.value = singlePageFitWidth ? 'scrolling' : String(singlePageWidth);
  }

  return { defaults, fromSettings, changes, updateSelect };
})();
