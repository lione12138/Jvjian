'use strict';

const jujianFeedback = (() => {
  const maxFileBytes = 12 * 1024 * 1024;
  const maxAttachmentLength = 4 * 256 * 1024;
  const maxImagesBytes = 6 * 1024 * 1024;
  const supportedImage = /^image\/(png|jpeg|webp)$/;
  const markup = `
    <style>
      #feedback-open{padding:0;border:0;background:none;color:#206d55;font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
      #feedback-dialog{width:min(400px,calc(100vw - 32px));box-sizing:border-box;max-height:calc(100dvh - 24px);padding:18px;border:1px solid #b7cfc0;border-radius:12px;background:#f8fbf8;color:#243a30;font:13px/1.6 system-ui,"Microsoft YaHei",sans-serif;pointer-events:auto}
      #feedback-dialog::backdrop{background:#17292166}
      #feedback-dialog h2{margin:0 0 8px;font-size:17px}
      #feedback-dialog label{display:block;margin:0 0 6px}
      #feedback-message,#feedback-email{display:block;box-sizing:border-box;width:100%;padding:8px;border:1px solid #b7cfc0;border-radius:6px;font:inherit}
      #feedback-message{min-height:94px;resize:vertical}
      #feedback-dialog #feedback-mode-label{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:10px 0 6px}
      #feedback-mode{font:inherit}
      #feedback-email-hint{margin:4px 0;color:#3c5e4e;font-size:12px}
      .feedback-picture{display:flex;align-items:center;gap:8px;margin:10px 0 4px}
      .feedback-picture button,.feedback-thumbnail button{padding:4px 8px;border:1px solid #b7cfc0;border-radius:6px;background:#fff;color:inherit;font:inherit;cursor:pointer}
      #feedback-image-preview:not([hidden]){display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px;max-height:208px;overflow:auto;margin:8px 0}
      .feedback-thumbnail{display:grid;justify-items:center;gap:4px;min-width:0;padding:4px;border:1px solid #d8e5db;border-radius:6px}
      #feedback-image-hint{margin:4px 0;color:#3c5e4e;font-size:12px}
      #feedback-status{margin:8px 0;min-height:1.6em;color:#3c5e4e}
      .feedback-actions{display:flex;justify-content:flex-end;gap:8px}
      .feedback-actions button{padding:6px 14px;border:1px solid #b7cfc0;border-radius:6px;background:white;color:#243a30;font:inherit;cursor:pointer}
      .feedback-actions button[type=submit]{border-color:#206d55;background:#206d55;color:white}
      .feedback-actions button:disabled{opacity:.65;cursor:wait}
    </style>
    <button id="feedback-open" type="button" aria-haspopup="dialog">问题反馈</button>
    <dialog id="feedback-dialog" aria-labelledby="feedback-title">
      <h2 id="feedback-title">问题反馈</h2>
      <form id="feedback-form">
        <label for="feedback-message">描述你遇到的问题</label>
        <textarea id="feedback-message" rows="4" maxlength="2000"></textarea>
        <div class="feedback-picture">
          <button id="feedback-image-pick" type="button" aria-describedby="feedback-image-hint">添加图片</button>
          <span id="feedback-image-count" role="status"></span>
        </div>
        <p id="feedback-image-hint">可多选 PNG、JPG 或 WebP，压缩后合计最多 6 MB。图片随反馈发送，请先检查是否含个人信息。</p>
        <div id="feedback-image-preview" hidden></div>
        <label id="feedback-mode-label" for="feedback-mode">发送方式
          <select id="feedback-mode">
            <option value="anonymous">匿名发送</option>
            <option value="reply">留下邮箱以便回复</option>
          </select>
        </label>
        <div id="feedback-contact" hidden>
          <label for="feedback-email">回复邮箱</label>
          <input id="feedback-email" type="email" maxlength="254" autocomplete="email" aria-describedby="feedback-email-hint" required disabled>
          <p id="feedback-email-hint">邮箱会随反馈发给开发者，用于回复这条反馈。</p>
        </div>
        <p id="feedback-status" role="status" aria-live="polite"></p>
        <div class="feedback-actions">
          <button id="feedback-close" type="button">关闭</button>
          <button id="feedback-send" type="submit">发送</button>
        </div>
      </form>
    </dialog>`;

  async function prepareImage(file) {
    if (!supportedImage.test(file.type) || !file.size || file.size > maxFileBytes) {
      throw new Error('请选择 12 MB 以内的 PNG、JPG 或 WebP 图片。');
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('无法打开这张图片，请换一张。');
    }

    try {
      const canvas = document.createElement('canvas');
      function draw(scale, opaque) {
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (opaque) {
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      }
      let scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      let mimeType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      draw(scale, mimeType === 'image/jpeg');
      let base64 = canvas.toDataURL(mimeType, 0.90).split(',')[1];
      // Keep small screenshots lossless. Use JPEG for larger screenshots and photos.
      for (let attempt = 0; (!base64 || base64.length > maxAttachmentLength) && attempt < 3; attempt++) {
        if (mimeType === 'image/jpeg') scale *= 0.8;
        mimeType = 'image/jpeg';
        draw(scale, true);
        base64 = canvas.toDataURL(mimeType, 0.86).split(',')[1];
      }
      if (!base64 || base64.length > maxAttachmentLength) throw new Error('图片压缩后仍太大，请裁小后重试。');
      const thumbnail = document.createElement('canvas');
      const thumbnailScale = Math.min(1, 96 / canvas.width, 64 / canvas.height);
      thumbnail.width = Math.max(1, Math.round(canvas.width * thumbnailScale));
      thumbnail.height = Math.max(1, Math.round(canvas.height * thumbnailScale));
      thumbnail.getContext('2d').drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
      thumbnail.style.cssText = 'display:block;max-width:100%;height:auto;border-radius:4px';
      thumbnail.setAttribute('role', 'img');
      thumbnail.setAttribute('aria-label', '已添加的图片预览');
      const padding = base64.endsWith('==') ? 2 : Number(base64.endsWith('='));
      return {attachment: {mimeType, base64}, thumbnail, bytes: base64.length / 4 * 3 - padding};
    } finally {
      bitmap.close();
    }
  }

  function connect(root) {
    const find = id => root.getElementById(id);
    const dialog = find('feedback-dialog');
    const form = find('feedback-form');
    const field = find('feedback-message');
    const mode = find('feedback-mode');
    const contact = find('feedback-contact');
    const email = find('feedback-email');
    const status = find('feedback-status');
    const send = find('feedback-send');
    const pick = find('feedback-image-pick');
    const imageCount = find('feedback-image-count');
    const preview = find('feedback-image-preview');
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';
    const images = [];
    let totalBytes = 0;

    function updateImageList() {
      preview.hidden = !images.length;
      imageCount.textContent = images.length ? `已添加 ${images.length} 张` : '';
      images.forEach(({remove}, index) => remove.setAttribute('aria-label', `移除第 ${index + 1} 张图片`));
    }

    function setImageControlsDisabled(disabled) {
      pick.disabled = disabled;
      for (const {remove} of images) remove.disabled = disabled;
    }

    function addImage({attachment, thumbnail, bytes}) {
      const row = document.createElement('div');
      row.className = 'feedback-thumbnail';
      const privatePreview = document.createElement('div');
      privatePreview.attachShadow({mode: 'closed'}).append(thumbnail);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '移除';
      remove.disabled = send.disabled;
      const item = {attachment, bytes, remove};
      remove.addEventListener('click', () => {
        if (send.disabled) return;
        images.splice(images.indexOf(item), 1);
        totalBytes -= item.bytes;
        row.remove();
        updateImageList();
        status.textContent = '';
        pick.focus();
      });
      row.append(privatePreview, remove);
      preview.append(row);
      images.push(item);
      totalBytes += bytes;
    }

    pick.addEventListener('click', event => {
      if (event.isTrusted) picker.click();
    });
    picker.addEventListener('change', async () => {
      const files = Array.from(picker.files);
      picker.value = '';
      if (!files.length || send.disabled) return;
      send.disabled = true;
      setImageControlsDisabled(true);
      status.textContent = '正在处理图片…';
      const errors = new Set();
      for (const file of files) {
        try {
          const prepared = await prepareImage(file);
          if (totalBytes + prepared.bytes > maxImagesBytes) {
            errors.add('图片总大小超过 6 MB，已跳过放不下的图片。');
          } else {
            addImage(prepared);
          }
        } catch (error) {
          errors.add(error.message || '有图片无法处理。');
        }
      }
      send.disabled = false;
      setImageControlsDisabled(false);
      updateImageList();
      status.textContent = [...errors].join(' ');
    });

    function updateContact() {
      const canReply = mode.value === 'reply';
      contact.hidden = email.disabled = !canReply;
    }

    mode.addEventListener('change', updateContact);

    find('feedback-open').addEventListener('click', () => {
      if (!send.disabled) status.textContent = '';
      dialog.showModal();
      field.focus();
    });
    find('feedback-close').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', event => event.preventDefault());
    send.addEventListener('click', async event => {
      event.preventDefault();
      if (!event.isTrusted || send.disabled || !form.reportValidity()) return;
      const message = field.value.trim();
      if (!message && !images.length) {
        status.textContent = '请描述问题或添加图片。';
        field.focus();
        return;
      }
      const canReply = mode.value === 'reply';
      if (canReply && !email.reportValidity()) return;
      const request = {type: 'submit-feedback', message};
      if (canReply) request.replyEmail = email.value.trim();
      if (images.length) request.images = images.map(({attachment}) => attachment);
      send.disabled = mode.disabled = email.readOnly = field.readOnly = true;
      setImageControlsDisabled(true);
      status.textContent = '正在发送…';
      try {
        const result = await chrome.runtime.sendMessage(request);
        if (result === 'sent') {
          field.value = email.value = '';
          images.length = totalBytes = 0;
          preview.replaceChildren();
          updateImageList();
          mode.value = 'anonymous';
          updateContact();
          status.textContent = '谢谢你的反馈，更新已在路上';
        } else if (result === 'rate-limited') {
          status.textContent = '发送太频繁，请稍后再试。';
        } else if (result === 'reply-unavailable') {
          status.textContent = '邮箱回复暂不可用。请稍后重试，或切换为匿名发送。';
        } else if (result === 'image-unavailable') {
          status.textContent = '图片发送暂不可用。请稍后重试，或移除图片后发送。';
        } else if (result === 'invalid-image') {
          status.textContent = '有图片无法发送，请移除后重试。';
        } else if (result === 'images-too-large') {
          status.textContent = '附件总大小超过上限，请移除部分图片后重试。';
        } else if (result === 'invalid-attachment') {
          status.textContent = '请检查图片及填写的回复邮箱。';
        } else if (result === 'invalid-email') {
          status.textContent = '请填写有效的回复邮箱。';
          email.focus();
        } else {
          status.textContent = '发送未成功，请稍后重试。';
        }
      } catch {
        status.textContent = '发送未成功，请稍后重试。';
      } finally {
        send.disabled = mode.disabled = email.readOnly = field.readOnly = false;
        setImageControlsDisabled(false);
      }
    });
    return dialog;
  }

  return { markup, connect };
})();
