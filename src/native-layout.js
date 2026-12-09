/* Native pagination only: no API calls, canvas hooks, or copied discussions. */
(() => {
  'use strict';
  const ROOT_CLASS='jujian-single-page';
  const LONG_CLASS='jujian-long-page';
  const FIT_CLASS='jujian-fit-width';
  const SPLIT_DISCUSSION_CLASS='jujian-discussion-split';
  const DISCUSSION_GAP=12;
  const MIN_DISCUSSION_SIDE_WIDTH=320;
  const defaults={singlePageEnabled:true,...jujianPageWidth.defaults,...jujianPageCount.defaults,...jujianTypography.defaults,...jujianAppearance.defaults,...jujianDiscussion.defaults,...jujianFloatingSettings.defaults};
  let enabled=true,active=false,layoutTimer,ui,shadow;
  const typography={...jujianTypography.defaults};
  let typographyStyle;
  let appearance=jujianAppearance.defaults,appearanceStyle,refreshAppearance;
  let discussion=jujianDiscussion.defaults,refreshDiscussion;
  let floating=jujianFloatingSettings.defaults,refreshFloating,floatingReader;
  let wallpaperSource='',wallpaperRatio=0;
  let textColorFilter,paintedTextColor='';
  let pageCount=jujianPageCount.fromSettings(defaults);
  let pageWidth={...jujianPageWidth.defaults};
  let lastRoot=null,lastWidth=0,lastPageCount=1;
  function nativeRoot(){return document.querySelector('.wr_horizontalReader');}
  function resizeNative(){window.dispatchEvent(new Event('resize'));}
  function scheduleLayout(){
    clearTimeout(layoutTimer);
    layoutTimer=setTimeout(applyLayout,80);
  }
  function applyTypography(shouldApply){
    const declarations=jujianTypography.controls.flatMap(({key,property})=>{
      const value=typography[key] || (key==='readerLineHeight' && typography.readerFontSize ? '1.9' : '');
      return value ? [`${property}:${value}!important;`] : [];
    });
    // WeRead measures the prerendered text to position both canvas glyphs and underlines.
    const css=shouldApply&&declarations.length
      ? `html.${ROOT_CLASS} .wr_horizontalReader :is(.preRenderContent,.renderTargetContent) :is(p,li){${declarations.join('')}}`
      : '';
    if(typographyStyle.textContent===css)return false;
    typographyStyle.textContent=css;
    return true;
  }
  function applyAppearance(shouldApply){
    const wallpaper=appearance.readerWallpaper;
    if(shouldApply&&appearance.readerBackground==='wallpaper'&&wallpaper!==wallpaperSource){
      wallpaperSource=wallpaper;
      wallpaperRatio=0;
      if(wallpaper){
        const image=new Image();
        image.onload=()=>{
          if(wallpaperSource!==wallpaper)return;
          wallpaperRatio=image.naturalWidth/image.naturalHeight;
          applyAppearance(active);
        };
        image.src=wallpaper;
      }
    }
    const paper=shouldApply&&jujianAppearance.paperStyles(appearance,wallpaperRatio);
    const outer=shouldApply&&jujianAppearance.outerStyles(appearance);
    const selector=`html.${ROOT_CLASS} .wr_horizontalReader`;
    const color=shouldApply ? appearance.readerTextColor : '';
    // WeRead paints its own theme colors into the text canvas. Recolor that
    // layer's pixels while retaining their alpha and all original hit targets.
    if(color&&color!==paintedTextColor){
      if(!textColorFilter){
        textColorFilter=document.createElement('div');
        textColorFilter.style.cssText='position:fixed;width:0;height:0;overflow:hidden;pointer-events:none';
        textColorFilter.setAttribute('aria-hidden','true');
        document.documentElement.append(textColorFilter);
      }
      textColorFilter.innerHTML=`<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"><defs><filter id="jujian-text-color-filter" color-interpolation-filters="sRGB"><feFlood flood-color="${color}"/><feComposite in2="SourceGraphic" operator="in"/></filter></defs></svg>`;
      paintedTextColor=color;
    }
    const css=(paper?`${selector} .readerChapterContent{${paper}}`:'')+
      (outer?`${selector},${selector} .readerChapterContent_container{${outer}}`:'')+
      (color?`${selector} .wr_canvasContainer canvas{filter:url("#jujian-text-color-filter")!important;}
      ${selector} .renderTargetContent :is(p,li){color:${color}!important;}`:'');
    if(appearanceStyle.textContent!==css)appearanceStyle.textContent=css;
  }
  function applyLayout(){
    const root=nativeRoot(),shouldApply=enabled&&Boolean(root);
    const {singlePageWidth:width,singlePageFitWidth:fitWidth}=pageWidth;
    const layoutPageCount=shouldApply?pageCount:1;
    document.documentElement.classList.toggle(ROOT_CLASS,shouldApply);
    document.documentElement.classList.toggle(LONG_CLASS,layoutPageCount>1);
    document.documentElement.classList.toggle(FIT_CLASS,shouldApply&&fitWidth);
    const viewportWidth=document.documentElement.clientWidth;
    document.documentElement.style.setProperty('--jujian-viewport-width',`${viewportWidth}px`);
    document.documentElement.style.setProperty('--jujian-page-width',`${width}px`);
    document.documentElement.style.setProperty('--jujian-page-count',String(layoutPageCount));
    const typographyChanged=applyTypography(shouldApply);
    applyAppearance(shouldApply);
    const actualWidth=shouldApply?(document.querySelector('.wr_horizontalReader .readerChapterContent')?.clientWidth||0):0;
    document.documentElement.classList.toggle(SPLIT_DISCUSSION_CLASS,
      actualWidth>0&&discussion.discussionPosition!=='center'&&viewportWidth-actualWidth>=MIN_DISCUSSION_SIDE_WIDTH+3*DISCUSSION_GAP);
    if(typographyChanged||active!==shouldApply||lastRoot!==root||lastWidth!==actualWidth||lastPageCount!==layoutPageCount){
      if(lastPageCount>1&&lastPageCount!==layoutPageCount)resetScroll();
      active=shouldApply;lastRoot=root;lastWidth=actualWidth;
      lastPageCount=layoutPageCount;
      // Native reader measures min(html.clientWidth, body.clientWidth), then
      // repaginates into ONE column when that width is less than 1060px.
      resizeNative();
    }
    updateUI();
  }
  function resetScroll(){
    const viewport=document.scrollingElement;
    if(viewport)viewport.scrollTop=0;
  }
  function afterPagerClick(event){
    if(lastPageCount===1||!event.target.closest?.('.wr_horizontalReader .renderTarget_pager_button'))return;
    // Leave the native click and its handlers intact. Several consecutive pages
    // reuse the same canvas node, so a DOM replacement is not a navigation signal.
    requestAnimationFrame(resetScroll);
  }
  function handleSideDiscussionClick(event){
    if(!document.documentElement.classList.contains(SPLIT_DISCUSSION_CLASS)||event.composedPath().includes(ui))return;
    const target=event.target;
    if(target.closest?.('.reader_float_review_with_range_panel_wrapper'))return;
    const mask=nativeRoot()?.querySelector('.reader_float_review_with_range_panel_wrapper .wr_mask_Show');
    if(!mask)return;
    if(target.closest?.('.wr_horizontalReader .wr_underline_wrapper')){
      // WeRead updates the open list in place. Return from an open thread
      // with its own back button so it cannot cover the new list.
      const wrapper=mask.closest('.reader_float_review_with_range_panel_wrapper');
      const back=wrapper.querySelector('.reader_float_panel_reviewDetail_header .reader_float_panel_header_backBtn');
      if(back?.getClientRects().length)back.click();
      // Reset the reused list after the native click without scrolling the book.
      requestAnimationFrame(()=>{
        wrapper.querySelector('.reviews_panel .reader_float_panel_content_wrapper')
          ?.scrollTo({top:0,behavior:'instant'});
      });
      return;
    }
    mask.click();
  }
  function handleReadingKey(event){
    if(lastPageCount===1||event.defaultPrevented||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
    if(!['ArrowUp','ArrowDown','PageUp','PageDown','ArrowLeft','ArrowRight'].includes(event.key))return;
    if(event.composedPath().includes(ui))return;
    const target=event.target;
    const pager=target.closest?.('.renderTarget_pager_button');
    if(!pager&&target.closest?.('input,textarea,select,button,a,[contenteditable]:not([contenteditable="false"]),[role="dialog"],.readerControls,.readerCatalog'))return;
    const overlay=document.querySelector('.reader_float_review_with_range_panel_wrapper .reviews_panel, [role="dialog"][aria-modal="true"]');
    if(overlay?.getClientRects().length)return;
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
      requestAnimationFrame(resetScroll);
      return;
    }
    // The site's own keydown handler turns a whole native page on these keys.
    event.preventDefault();
    event.stopImmediatePropagation();
    const step=event.key.startsWith('Page')?Math.max(80,window.innerHeight-96):48;
    window.scrollBy(0,event.key.endsWith('Up')?-step:step);
  }
  function enterPagination(){
    if(nativeRoot())return;
    // The site's own switch from scrolling to paginated reading.
    document.querySelector('.readerControls_item.isNormalReader')?.click();
  }
  async function saveEnabled(value){
    enabled=Boolean(value);
    if(enabled)enterPagination();
    applyLayout();
    try{await chrome.storage.local.set({singlePageEnabled:enabled});}catch{}
  }
  function updateUI(){
    if(!shadow)return;
    const longPage=pageCount>1;
    floatingReader.render(floating,lastRoot,active,active?(longPage?'句间 · 长页':'句间 · 单页'):'句间 · 阅读',appearance.readerPanelFollowsBackground);
    shadow.getElementById('enable').textContent=active?'恢复原生布局':'启用单页阅读';
    shadow.getElementById('status').textContent=active
      ?(longPage?'向下滚动阅读，页底可翻到下一长页。':'单屏分页阅读')
      :enabled?'等待分页阅读器；点击下方按钮切换到单页。':'已恢复微信读书原生布局。';
    shadow.getElementById('page-count').value=String(pageCount);
    for(const {key} of jujianTypography.controls)shadow.getElementById(key).value=typography[key];
  }
  async function saveFloating(changes){
    floating=jujianFloatingSettings.normalize({...floating,...changes});
    refreshFloating(floating);
    updateUI();
    try{
      await chrome.storage.local.set(changes);
    }catch{
      const saved=await chrome.storage.local.get(jujianFloatingSettings.defaults).catch(()=>jujianFloatingSettings.defaults);
      floating=jujianFloatingSettings.normalize(saved);
      refreshFloating(floating);
      updateUI();
      shadow.getElementById('status').textContent='悬浮按钮设置保存失败，请重试。';
    }
  }
  function initUI(){
    ui=document.createElement('div');ui.id='jujian-native-reader';
    ui.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483600';
    shadow=ui.attachShadow({mode:'open'});
    shadow.innerHTML=`<style>
      :host{all:initial;font-family:system-ui,"Microsoft YaHei",sans-serif;color:#243a30}
      *{box-sizing:border-box}button,input,select{font:inherit}button{cursor:pointer}
      #fab{pointer-events:auto;position:fixed;right:22px;bottom:24px;padding:10px 15px;border:1px solid color-mix(in srgb,currentColor 26%,transparent);border-radius:999px;background:#262628;color:#fff;font-size:13px;font-variant-numeric:tabular-nums;touch-action:none;user-select:none;white-space:nowrap;max-width:calc(100vw - 24px)}
      #fab:active{cursor:grabbing}#fab:focus-visible{outline:2px solid currentColor;outline-offset:3px}
      #fab::after{content:"";position:absolute;inset-inline:11px;bottom:4px;height:2px;pointer-events:none;opacity:.45;background:linear-gradient(to right,currentColor var(--jujian-fab-progress,0%),transparent var(--jujian-fab-progress,0%))}
      #panel{pointer-events:auto;position:fixed;right:22px;bottom:76px;width:min(320px,calc(100vw - 24px));padding:18px;border:1px solid #b7cfc0;border-radius:14px;background:#f8fbf8;color:#243a30;box-shadow:0 8px 30px #0004;font-size:13px;line-height:1.6}
      #panel{max-height:calc(100dvh - 96px);overflow:auto}
      #panel[hidden]{display:none}h2{margin:0;font-size:17px}p{margin:10px 0}#status{color:#486958}#close{float:right;border:0;background:transparent;font-size:21px;color:#567060;padding:0 3px}
      #enable{width:100%;border:0;border-radius:8px;padding:10px;background:#206d55;color:white;font-weight:600}
      #mini-window{width:100%;margin-top:8px;padding:8px;border:1px solid #b7cfc0;border-radius:8px;background:transparent;color:#206d55}
      label{display:flex;justify-content:space-between;margin-top:14px}input{width:100%;accent-color:#206d55}.hint{font-size:12px;color:#668071}
      label[hidden]{display:none}:is(.jujian-appearance,.jujian-discussion,.jujian-floating-settings){margin-top:14px}:is(.jujian-appearance,.jujian-discussion,.jujian-floating-settings) summary{cursor:pointer;font-weight:600}
      input[type=color]{width:48px;height:28px}
      input[type=file]{max-width:100%}
      .project-links{display:flex;justify-content:space-between;gap:12px;margin-top:14px;padding-top:12px;border-top:1px solid #d6e3da;font-size:12px}
      .project-links a,#floating-visibility{color:#206d55;text-decoration:underline;text-underline-offset:3px}
      #floating-visibility{padding:0;border:0;background:none}
      #floating-reset{padding:4px 9px;border:1px solid #b7cfc0;border-radius:6px;background:none;color:inherit}
      #floating-reset:disabled{opacity:.55;cursor:default}
      #panel[data-follow-reader-background]{--jujian-panel-outline:color-mix(in srgb,currentColor 42%,transparent);border-color:var(--jujian-panel-outline)}
      #panel[data-follow-reader-background] :is(#status,#close,#mini-window,.hint,.project-links a,#floating-visibility,#feedback-open){color:inherit}
      #panel[data-follow-reader-background] :is(#mini-window,#floating-reset,.project-links){border-color:var(--jujian-panel-outline)}
      #panel[data-follow-reader-background] :is(input,select,button):not(#feedback-dialog *,#enable){color-scheme:var(--jujian-panel-color-scheme)}
    </style><button id="fab" type="button" aria-expanded="false" aria-controls="panel" title="点击打开句间设置，拖动可移动">句间 · 阅读</button>
    <section id="panel" hidden aria-label="句间阅读设置"><button id="close" aria-label="关闭阅读设置">×</button>
    <h2>句间 · 0.3.35</h2><p id="status" role="status"></p>
    <button id="enable">启用单页阅读</button>
    <button id="mini-window" type="button">打开阅读小窗</button>
    <p id="mini-window-status" role="status" hidden></p>
    <label>每个长页约含 <select id="page-count">${jujianPageCount.options}</select></label>
    <label for="page-width">页宽 <select id="page-width"></select></label>
    ${jujianTypography.markup}
    ${jujianAppearance.textColorMarkup}
    ${jujianAppearance.markup}
    ${jujianDiscussion.markup}
    ${jujianFloatingSettings.markup}
    <p class="hint">点击正文虚线查看书友想法。</p>
    <footer class="project-links">
      <button id="floating-visibility" type="button">隐藏</button>
      ${jujianFeedback.markup}
      <a href="https://github.com/lione12138/Jvjian" target="_blank" rel="noopener noreferrer">支持一下 · GitHub Star</a>
    </footer></section>`;
    const panel=shadow.getElementById('panel'),fab=shadow.getElementById('fab');
    floatingReader=jujianFloatingReader.connect(fab,panel,position=>saveFloating({floatingPosition:position}));
    const close=floatingReader.closePanel;
    refreshFloating=jujianFloatingSettings.connect(shadow,saveFloating);
    refreshFloating(floating);
    shadow.getElementById('close').addEventListener('click',close);
    shadow.getElementById('enable').addEventListener('click',()=>saveEnabled(!active));
    const miniWindowButton=shadow.getElementById('mini-window');
    const miniWindowStatus=shadow.getElementById('mini-window-status');
    miniWindowButton.addEventListener('click',async()=>{
      miniWindowButton.disabled=true;
      miniWindowStatus.hidden=true;
      try{
        const opened=await chrome.runtime.sendMessage({type:'open-mini-reader'});
        if(!opened)throw new Error('Reading window could not open');
        close();
      }catch{
        miniWindowStatus.hidden=false;
        miniWindowStatus.textContent='小窗未能打开，请刷新阅读页后重试。';
      }finally{
        miniWindowButton.disabled=false;
      }
    });
    shadow.getElementById('page-count').addEventListener('change',event=>{
      pageCount=Number(event.target.value);
      applyLayout();
      chrome.storage.local.set({longPageCount:pageCount});
    });
    const widthSelect=shadow.getElementById('page-width');
    jujianPageWidth.updateSelect(widthSelect,pageWidth);
    widthSelect.addEventListener('change',()=>chrome.storage.local.set(jujianPageWidth.changes(widthSelect.value)));
    for(const control of jujianTypography.controls){
      const {key}=control;
      shadow.getElementById(key).addEventListener('change',event=>{
        typography[key]=jujianTypography.valueFor(control,event.target.value);
        applyLayout();
        chrome.storage.local.set({[key]:typography[key]});
      });
    }
    refreshAppearance=jujianAppearance.connect(shadow,changes=>chrome.storage.local.set(changes));
    refreshAppearance(appearance);
    refreshDiscussion=jujianDiscussion.connect(shadow,changes=>chrome.storage.local.set(changes));
    refreshDiscussion(discussion);
    document.addEventListener('click',event=>{
      if(!panel.hidden&&!event.composedPath().includes(ui))close();
    },true);
    const feedbackDialog=jujianFeedback.connect(shadow);
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!feedbackDialog.open)close();});
    document.documentElement.append(ui);
  }
  async function init(){
    const style=document.createElement('style');style.id='jujian-native-layout-style';
    const lookup=`html.${LONG_CLASS} .wr_horizontalReader .reader_float_search_panel_wrapper`;
    const lookupPositioner='.float_panel_position_wrapper:has(> .search_panel .search_panel_header_wrapper)';
    style.textContent=`
      /* Keep the body below the native two-column threshold even when the
         chapter is wider. The chapter width controls line breaks and canvas size. */
      html.${ROOT_CLASS}{--jujian-sheet-width:min(var(--jujian-viewport-width),var(--jujian-page-width))}
      /* The scrolling reader uses 800/616/488px for text at its desktop
         breakpoints. Add the paginator's 70px text gutter on each side. */
      html.${FIT_CLASS}{--jujian-sheet-width:min(var(--jujian-viewport-width),940px)}
      @media(max-width:1365px){
        html.${FIT_CLASS}{--jujian-sheet-width:min(var(--jujian-viewport-width),756px)}
      }
      @media(max-width:1023px){
        html.${FIT_CLASS}{--jujian-sheet-width:min(var(--jujian-viewport-width),628px)}
      }
      @media(max-width:767px){
        html.${FIT_CLASS}{--jujian-sheet-width:var(--jujian-viewport-width)}
      }
      html.${ROOT_CLASS} body{
        width:min(1059px,var(--jujian-sheet-width))!important;max-width:100%!important;min-width:0!important;margin-inline:0!important;
        overflow:visible!important
      }
      html.${ROOT_CLASS} .wr_horizontalReader{width:var(--jujian-viewport-width)!important;max-width:none!important}
      /* Native drag-selection uses renderTargetContainer.offsetLeft. Use the
         viewport-wide parent as its coordinate origin for a centered sheet. */
      html.${ROOT_CLASS} .readerChapterContent_container{position:relative}
      html.${ROOT_CLASS} .wr_horizontalReader .readerChapterContent{position:static;width:var(--jujian-sheet-width)!important;max-width:none!important;box-sizing:border-box;margin-inline:auto!important}
      html.${ROOT_CLASS} .wr_horizontalReader{--jujian-paper-base:#1c1c1d;--jujian-color-strength:32%;--jujian-outer-base:#262628;--jujian-outer-strength:18%;--jujian-page-margin:132px;--jujian-wallpaper-top:72px;--jujian-wallpaper-height:calc(100vh - var(--jujian-page-margin))}
      html.${ROOT_CLASS} .wr_whiteTheme .wr_horizontalReader{--jujian-paper-base:#fff;--jujian-color-strength:63%;--jujian-outer-base:#f4f5f7;--jujian-outer-strength:35%}
      html.${LONG_CLASS} .wr_horizontalReader{--jujian-wallpaper-height:calc(100vh - var(--jujian-wallpaper-top))}
      @media(max-width:700px){
        html.${ROOT_CLASS} .wr_horizontalReader{--jujian-page-margin:0px;--jujian-wallpaper-top:0px;--jujian-wallpaper-height:100vh}
      }
      html.${ROOT_CLASS} .wr_horizontalReader .readerControls{right:calc((var(--jujian-viewport-width) - var(--jujian-sheet-width))/2 + 8px)!important}
      @media(min-width:701px){
        /* On a normal-height sheet the reader subtracts a 66px vertical
           gutter itself. Preserve both the paper's top and that local origin. */
        html.${ROOT_CLASS}:not(.${LONG_CLASS}) .readerChapterContent_container{box-sizing:border-box;border-top:66px solid transparent}
        html.${ROOT_CLASS}:not(.${LONG_CLASS}) .wr_horizontalReader .readerChapterContent{height:calc(100vh - 132px);margin-top:6px}
      }
      /* Native font layout, canvas and the underline hit targets all read
         readerChapterContent.clientHeight. Set a real layout height; scaling
         the bitmap would only magnify the original page. */
      html.${LONG_CLASS}{overflow-y:auto!important;overflow-anchor:none}
      html.${LONG_CLASS} body,html.${LONG_CLASS} #app{height:auto!important}
      html.${LONG_CLASS} #app{overflow:visible!important}
      /* Multiply the ordinary content height, then add one set of margins. */
      html.${LONG_CLASS} .wr_horizontalReader{--jujian-sheet-height:max(100vh,calc((100vh - var(--jujian-page-margin)) * var(--jujian-page-count) + var(--jujian-page-margin)));height:var(--jujian-sheet-height)!important;max-height:none!important}
      html.${LONG_CLASS} .wr_horizontalReader .readerChapterContent{height:calc(var(--jujian-sheet-height) - var(--jujian-page-margin))!important;max-height:none!important;flex:none!important}
      /* WeRead centers the lookup in its container, which now spans a long page. */
      ${lookup}:has(> .float_panel_position_wrapper > .search_panel:not([hidden],[style*="display: none"],[style*="display:none"]) .search_panel_header_wrapper){
        position:fixed!important;inset:0!important;width:var(--jujian-viewport-width)!important;height:100dvh!important
      }
      ${lookup} > ${lookupPositioner}{
        position:relative!important;inset:auto!important;margin:auto!important;
        height:auto!important;max-height:calc(100dvh - 24px)!important;max-width:calc(100% - 24px)
      }
      ${lookup} > ${lookupPositioner} > .search_panel{
        min-width:0;min-height:0;max-width:100%;max-height:calc(100dvh - 24px)!important
      }
      ${lookup} > ${lookupPositioner} .search_panel .reader_float_panel_content_wrapper{
        min-height:0;overflow-y:auto;overscroll-behavior-y:contain
      }
      html.${ROOT_CLASS} .reader_float_review_with_range_panel_wrapper{position:fixed!important;inset:0!important;height:100%!important;width:var(--jujian-viewport-width)!important;align-items:center;justify-content:center}
      /* The fixed backdrop can bypass the wrapper in the scroll chain. */
      html.${LONG_CLASS} .reader_float_review_with_range_panel_wrapper,
      html.${LONG_CLASS} .reader_float_review_with_range_panel_wrapper .wr_mask{
        overflow:hidden;overscroll-behavior-y:contain
      }
      html.${LONG_CLASS} .reader_float_review_with_range_panel_wrapper .reviews_panel{max-height:calc(100dvh - 32px)!important;margin:auto!important}
      html.${ROOT_CLASS} .reader_float_review_with_range_panel_wrapper .reviews_panel{
        width:var(--jujian-discussion-width,600px);height:var(--jujian-discussion-height,auto);
        max-width:calc(var(--jujian-viewport-width) - 24px);box-sizing:border-box
      }
      html.${ROOT_CLASS}.jujian-discussion-background .reader_float_review_with_range_panel_wrapper .reviews_panel{
        --jujian-discussion-base:#323234;
        --jujian-discussion-background-color:color-mix(in srgb,var(--jujian-discussion-base),var(--jujian-discussion-tint) var(--jujian-color-strength,32%));
        background-color:var(--jujian-discussion-background-color)!important;
        background-image:linear-gradient(
          color-mix(in srgb,var(--jujian-discussion-base) var(--jujian-discussion-image-tint),transparent),
          color-mix(in srgb,var(--jujian-discussion-base) var(--jujian-discussion-image-tint),transparent)
        ),var(--jujian-discussion-image)!important;
        background-size:100% 100%,var(--jujian-discussion-image-fit)!important;
        background-position:center,var(--jujian-discussion-image-position)!important;
        background-repeat:no-repeat!important
      }
      html.${ROOT_CLASS}.jujian-discussion-background .wr_whiteTheme .reader_float_review_with_range_panel_wrapper .reviews_panel{
        --jujian-discussion-base:#fff
      }
      html.${ROOT_CLASS}.jujian-discussion-background .reader_float_review_with_range_panel_wrapper .reviews_panel :is(
        .reader_float_reviews_panel,.reader_float_panel_reviewDetail,
        .reader_float_reviews_panel_item,.reader_float_panel_reviewDetail_header,
        .reader_float_panel_reviewDetail_scroll_area,.reader_float_panel_reviewDetail_content,
        .reader_float_panel_reviewDetail_comment_list,.reader_float_panel_reviewDetail_comment_list_item,
        .reader_float_panel_overlay_wrapper
      ){background-color:transparent!important;background-image:none!important}
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right){
        --jujian-discussion-gutter:calc((var(--jujian-viewport-width) - var(--jujian-sheet-width)) / 2);
        --jujian-discussion-side-width:min(var(--jujian-discussion-width,600px),max(${MIN_DISCUSSION_SIDE_WIDTH}px,calc(var(--jujian-viewport-width) - var(--jujian-sheet-width) - ${3*DISCUSSION_GAP}px)),calc(var(--jujian-viewport-width) - ${2*DISCUSSION_GAP}px));
        --jujian-discussion-paper-shift:clamp(0px,calc(var(--jujian-discussion-side-width) + ${2*DISCUSSION_GAP}px - var(--jujian-discussion-gutter)),max(0px,calc(var(--jujian-discussion-gutter) - ${DISCUSSION_GAP}px)))
      }
      html.${ROOT_CLASS}.jujian-discussion-left{
        --jujian-discussion-align:flex-start;
        --jujian-discussion-paper-x:var(--jujian-discussion-paper-shift)
      }
      html.${ROOT_CLASS}.jujian-discussion-right{
        --jujian-discussion-align:flex-end;
        --jujian-discussion-paper-x:calc(-1 * var(--jujian-discussion-paper-shift))
      }
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right) .reader_float_review_with_range_panel_wrapper{
        justify-content:var(--jujian-discussion-align)
      }
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right) .reader_float_review_with_range_panel_wrapper .float_panel_position_wrapper{
        position:relative!important;inset:auto!important;margin:auto ${DISCUSSION_GAP}px!important
      }
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right) .reader_float_review_with_range_panel_wrapper .reviews_panel{
        width:var(--jujian-discussion-side-width)
      }
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right) .reader_float_review_with_range_panel_wrapper .wr_mask{
        background:transparent!important
      }
      html.${SPLIT_DISCUSSION_CLASS} .reader_float_review_with_range_panel_wrapper,
      html.${SPLIT_DISCUSSION_CLASS} .reader_float_review_with_range_panel_wrapper .wr_mask{
        pointer-events:none!important
      }
      html.${SPLIT_DISCUSSION_CLASS} .reader_float_review_with_range_panel_wrapper .reviews_panel{
        pointer-events:auto
      }
      html.${ROOT_CLASS}.${SPLIT_DISCUSSION_CLASS} .reader_float_review_with_range_panel_wrapper .float_panel_position_wrapper{
        margin-block:${DISCUSSION_GAP}px auto!important
      }
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right) .reader_float_review_with_range_panel_wrapper .reviews_panel .reader_float_panel_overlay_wrapper{
        inset-inline:0!important
      }
      /* The viewport-fixed discussion is inside the chapter. Shift the chapter with
         margins so the floating panel stays anchored to the viewport. */
      html.${ROOT_CLASS}:is(.jujian-discussion-left,.jujian-discussion-right) .wr_horizontalReader:has(
        .reader_float_review_with_range_panel_wrapper .reviews_panel:not([hidden],[style*="display: none"],[style*="display:none"])
      ) .readerChapterContent{
        margin-left:calc(var(--jujian-discussion-gutter) + var(--jujian-discussion-paper-x))!important;
        margin-right:calc(var(--jujian-discussion-gutter) - var(--jujian-discussion-paper-x))!important
      }
      html.${ROOT_CLASS} .reader_float_review_with_range_panel_wrapper .reader_float_reviews_panel_item_content{
        font-size:var(--jujian-discussion-size,19px);line-height:1.6;max-height:8em;overflow-wrap:anywhere
      }
      html.${ROOT_CLASS} .reader_float_review_with_range_panel_wrapper .reader_float_panel_reviewDetail_content,
      html.${ROOT_CLASS} .reader_float_review_with_range_panel_wrapper .reader_float_panel_reviewDetail_content.ck-content :is(p,ul,ol,blockquote){
        font-size:var(--jujian-discussion-size,20px);line-height:1.6;overflow-wrap:anywhere
      }
      html.${ROOT_CLASS} .reader_float_review_with_range_panel_wrapper :is(
        .reader_float_panel_reviewDetail_comment_list_item_content,
        .reader_float_panel_reviewDetail_comment_list_item_content_reply
      ){font-size:var(--jujian-discussion-size,18px);line-height:1.6;overflow-wrap:anywhere}
      html.${ROOT_CLASS}.jujian-discussion-font .reader_float_review_with_range_panel_wrapper :is(
        .reader_float_reviews_panel_item_content,
        .reader_float_panel_reviewDetail_content,
        .reader_float_panel_reviewDetail_content.ck-content :is(p,ul,ol,blockquote),
        .reader_float_panel_reviewDetail_comment_list_item_content,
        .reader_float_panel_reviewDetail_comment_list_item_content_reply
      ){font-family:var(--jujian-discussion-font)}
    `;
    document.documentElement.append(style);
    typographyStyle=document.createElement('style');
    typographyStyle.id='jujian-typography-style';
    document.documentElement.append(typographyStyle);
    appearanceStyle=document.createElement('style');
    appearanceStyle.id='jujian-appearance-style';
    document.documentElement.append(appearanceStyle);
    try{
      const settings=await chrome.storage.local.get(defaults);
      enabled=settings.singlePageEnabled!==false;
      pageCount=jujianPageCount.fromSettings(settings);
      pageWidth=jujianPageWidth.fromSettings(settings);
      appearance=jujianAppearance.normalize(settings);
      discussion=jujianDiscussion.normalize(settings);
      floating=jujianFloatingSettings.normalize(settings);
      for(const control of jujianTypography.controls){
        typography[control.key]=jujianTypography.valueFor(control,settings[control.key]);
      }
    }catch{}
    initUI();
    jujianDiscussion.applyTo(document.documentElement,discussion);
    if(enabled)enterPagination();
    applyLayout();
    new MutationObserver(records=>{
      if(records.some(record=>!ui.contains(record.target)))scheduleLayout();
    }).observe(document.body,{childList:true,subtree:true});
    window.addEventListener('resize',scheduleLayout,{passive:true});
    window.addEventListener('keydown',handleReadingKey,true);
    window.addEventListener('click',handleSideDiscussionClick,true);
    window.addEventListener('click',afterPagerClick,true);
    chrome.storage.onChanged.addListener((changes,area)=>{
      if(area!=='local'||!Object.keys(changes).some(key=>Object.hasOwn(defaults,key)))return;
      const floatingChanges=Object.keys(changes).filter(key=>Object.hasOwn(jujianFloatingSettings.defaults,key));
      if(floatingChanges.length){
        floating=jujianFloatingSettings.normalize({
          ...floating,...Object.fromEntries(floatingChanges.map(key=>[key,changes[key].newValue])),
        });
        refreshFloating(floating);
        const feedbackDialog=shadow.getElementById('feedback-dialog');
        if(floating.floatingHidden&&feedbackDialog.open)feedbackDialog.close();
      }
      const discussionChanges=Object.keys(changes).filter(key=>Object.hasOwn(jujianDiscussion.defaults,key));
      if(discussionChanges.length){
        discussion=jujianDiscussion.normalize({
          ...discussion,...Object.fromEntries(discussionChanges.map(key=>[key,changes[key].newValue])),
        });
        refreshDiscussion(discussion);
        jujianDiscussion.applyTo(document.documentElement,discussion);
      }
      if(changes.singlePageEnabled)enabled=changes.singlePageEnabled.newValue!==false;
      if(changes.longPageCount)pageCount=jujianPageCount.fromSettings({longPageCount:changes.longPageCount.newValue});
      if(changes.singlePageWidth||changes.singlePageFitWidth){
        for(const key of Object.keys(jujianPageWidth.defaults)){
          if(changes[key])pageWidth[key]=changes[key].newValue;
        }
        pageWidth=jujianPageWidth.fromSettings(pageWidth);
        jujianPageWidth.updateSelect(shadow.getElementById('page-width'),pageWidth);
      }
      const appearanceChanges=Object.keys(changes).filter(key=>Object.hasOwn(jujianAppearance.defaults,key));
      if(appearanceChanges.length){
        appearance=jujianAppearance.normalize({
          ...appearance,...Object.fromEntries(appearanceChanges.map(key=>[key,changes[key].newValue])),
        });
        refreshAppearance(appearance);
      }
      for(const control of jujianTypography.controls){
        if(changes[control.key]){
          typography[control.key]=jujianTypography.valueFor(control,changes[control.key].newValue);
        }
      }
      if(changes.singlePageEnabled&&enabled)enterPagination();
      applyLayout();
    });
  }
  init();
})();
