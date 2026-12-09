'use strict';

const jujianDiscussion = (() => {
  function pixelOptions(start, end, step) {
    const options = [];
    for (let size = start; size <= end; size += step) {
      options.push([`${size}px`, `${size} px`]);
    }
    return options;
  }

  const fontOptions = jujianTypography.controls.find(control => control.property === 'font-family').options;
  const controls = [
    { key: 'discussionPosition', label: '面板位置', options: [['left', '左侧'], ['center', '居中'], ['right', '右侧']] },
    { key: 'discussionWidth', label: '面板宽度', options: pixelOptions(360, 1000, 40) },
    { key: 'discussionHeight', label: '面板高度', options: [['', '自动'], ...pixelOptions(320, 960, 80)] },
    { key: 'discussionFontFamily', label: '想法字体', options: fontOptions },
    { key: 'discussionFontSize', label: '想法与评论字号', options: [['', '默认'], ...pixelOptions(14, 32, 1)] },
  ];
  const defaults = {
    discussionPosition: 'center',
    discussionWidth: '600px',
    discussionHeight: '',
    discussionFontFamily: '',
    discussionFontSize: '',
    discussionBackground: 'native',
    discussionCustomColor: '#a9d7ac',
    discussionWallpaper: '',
    discussionWallpaperOpacity: 20,
    discussionWallpaperFit: 'contain',
    discussionWallpaperX: 50,
    discussionWallpaperY: 50,
  };
  const markup = `<details id="discussion-settings" class="jujian-discussion">
    <summary>书友想法</summary>
    ${jujianTypography.selectMarkup(controls)}
    <label>想法背景<select id="discussion-background">
      <option value="native">跟随微信读书</option><option value="amber">暖黄</option>
      <option value="green">豆绿</option><option value="blue">浅蓝</option>
      <option value="rose">浅粉</option><option value="custom">自选颜色</option>
      <option value="wallpaper">本地图片</option>
    </select></label>
    <label id="discussion-color-row" hidden>自选颜色<input id="discussion-background-color" type="color"></label>
    <div id="discussion-wallpaper-options" hidden>
      <label for="discussion-wallpaper">选择本地图片</label>
      <input id="discussion-wallpaper" type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif">
      <label>图片显示方式<select id="discussion-wallpaper-fit">
        <option value="contain">完整显示</option><option value="cover">铺满裁切</option>
      </select></label>
      <label for="discussion-wallpaper-x">横向位置 <output id="discussion-x-value">50%</output></label>
      <input id="discussion-wallpaper-x" type="range" min="0" max="100" value="50">
      <label for="discussion-wallpaper-y">纵向位置 <output id="discussion-y-value">50%</output></label>
      <input id="discussion-wallpaper-y" type="range" min="0" max="100" value="50">
      <label for="discussion-wallpaper-opacity">图片不透明度 <output id="discussion-opacity-value">20%</output></label>
      <input id="discussion-wallpaper-opacity" type="range" min="0" max="100" value="20">
      <button id="discussion-wallpaper-remove" type="button">移除图片</button>
      <p class="hint">图片仅保存在当前浏览器，支持 25 MB 以内的图片。</p>
    </div>
    <p id="discussion-background-status" role="status" hidden></p>
  </details>`;

  function normalize(values) {
    const background = jujianAppearance.normalize({
      readerBackground: values.discussionBackground,
      readerCustomColor: values.discussionCustomColor ?? defaults.discussionCustomColor,
      readerWallpaper: values.discussionWallpaper,
      readerWallpaperOpacity: values.discussionWallpaperOpacity,
      readerWallpaperFit: values.discussionWallpaperFit,
      readerWallpaperX: values.discussionWallpaperX,
      readerWallpaperY: values.discussionWallpaperY,
    });
    const typography = Object.fromEntries(controls.map(control => {
      const {key} = control;
      return [key, jujianTypography.valueFor(control, values[key]) || defaults[key]];
    }));
    return {...typography,
      discussionBackground: background.readerBackground,
      discussionCustomColor: background.readerCustomColor,
      discussionWallpaper: background.readerWallpaper,
      discussionWallpaperOpacity: background.readerWallpaperOpacity,
      discussionWallpaperFit: background.readerWallpaperFit,
      discussionWallpaperX: background.readerWallpaperX,
      discussionWallpaperY: background.readerWallpaperY,
    };
  }

  function connect(root, save) {
    const fields = controls.map(({key}) => [key, root.getElementById(key)]);
    for (const [key, select] of fields) {
      select.addEventListener('change', () => save({[key]: select.value}));
    }
    const byId = id => root.getElementById(id);
    const mode = byId('discussion-background');
    const color = byId('discussion-background-color');
    const file = byId('discussion-wallpaper');
    const fit = byId('discussion-wallpaper-fit');
    const remove = byId('discussion-wallpaper-remove');
    const status = byId('discussion-background-status');
    const sliders = [
      ['opacity', 'discussionWallpaperOpacity'],
      ['x', 'discussionWallpaperX'],
      ['y', 'discussionWallpaperY'],
    ].map(([id, key]) => ({key,
      input: byId(`discussion-wallpaper-${id}`),
      output: byId(`discussion-${id}-value`),
    }));
    let hasWallpaper = false;
    const show = message => {
      status.hidden = false;
      status.textContent = message;
    };
    const refresh = () => {
      byId('discussion-color-row').hidden = mode.value !== 'custom';
      byId('discussion-wallpaper-options').hidden = mode.value !== 'wallpaper';
      for (const {input, output} of sliders) output.textContent = `${input.value}%`;
    };
    const persist = async changes => {
      try {
        await save(changes);
        status.hidden = true;
      } catch {
        show('想法背景保存失败，请重试。');
      }
    };
    mode.addEventListener('change', () => {
      refresh();
      void persist({discussionBackground: mode.value});
    });
    color.addEventListener('change', () => persist({discussionCustomColor: color.value}));
    fit.addEventListener('change', () => persist({discussionWallpaperFit: fit.value}));
    for (const {key, input} of sliders) {
      input.addEventListener('input', refresh);
      input.addEventListener('change', () => persist({[key]: Number(input.value)}));
    }
    file.addEventListener('change', async () => {
      const selected = file.files[0];
      if (!selected) return;
      file.disabled = true;
      remove.disabled = true;
      show('正在处理图片…');
      try {
        const image = await jujianAppearance.encodeWallpaper(selected);
        await save({discussionWallpaper: image});
        status.hidden = true;
      } catch {
        show('图片无法读取或保存。请换一张 25 MB 以内的图片。');
      } finally {
        file.value = '';
        file.disabled = false;
        remove.disabled = !hasWallpaper;
      }
    });
    remove.addEventListener('click', () => persist({discussionWallpaper: ''}));
    return values => {
      for (const [key, select] of fields) select.value = values[key];
      mode.value = values.discussionBackground;
      color.value = values.discussionCustomColor;
      fit.value = values.discussionWallpaperFit;
      for (const {key, input} of sliders) input.value = String(values[key]);
      hasWallpaper = Boolean(values.discussionWallpaper);
      remove.disabled = !hasWallpaper || file.disabled;
      refresh();
    };
  }

  function applyTo(root, values) {
    const {discussionPosition, discussionWidth, discussionHeight, discussionFontFamily, discussionFontSize} = values;
    root.style.setProperty('--jujian-discussion-width', discussionWidth);
    root.style.setProperty('--jujian-discussion-height', discussionHeight ? `min(${discussionHeight}, calc(100dvh - 60px))` : '');
    root.style.setProperty('--jujian-discussion-size', discussionFontSize);
    root.style.setProperty('--jujian-discussion-font', discussionFontFamily);
    root.classList.toggle('jujian-discussion-font', Boolean(discussionFontFamily));
    root.classList.toggle('jujian-discussion-left', discussionPosition === 'left');
    root.classList.toggle('jujian-discussion-right', discussionPosition === 'right');
    const background = values.discussionBackground;
    const color = background === 'custom' ? values.discussionCustomColor : jujianAppearance.presets[background];
    const wallpaper = background === 'wallpaper' ? values.discussionWallpaper : '';
    root.classList.toggle('jujian-discussion-background', Boolean(color || wallpaper));
    root.style.setProperty('--jujian-discussion-tint', color || 'var(--jujian-discussion-base)');
    root.style.setProperty('--jujian-discussion-image', wallpaper ? `url("${wallpaper}")` : 'none');
    root.style.setProperty('--jujian-discussion-image-tint', wallpaper ? `${100 - values.discussionWallpaperOpacity}%` : '0%');
    root.style.setProperty('--jujian-discussion-image-fit', values.discussionWallpaperFit);
    root.style.setProperty('--jujian-discussion-image-position', `${values.discussionWallpaperX}% ${values.discussionWallpaperY}%`);
  }

  return { defaults, markup, normalize, connect, applyTo };
})();
