'use strict';

importScripts('weread-api.js');

const FEEDBACK_ENDPOINT = 'https://jvjian-feedback.lionel8888888.workers.dev/feedback';
const maxImageBase64Length = 4 * 256 * 1024;
const maxImagesBytes = 6 * 1024 * 1024;

async function submitFeedback({message: text, replyEmail, images, image}) {
  const message = typeof text === 'string' ? text.trim() : '';
  const hasLegacyImage = image !== undefined;
  const hasImages = images !== undefined || hasLegacyImage;
  if ((!message && !hasImages) || message.length > 2000) return 'failed';
  const canReply = replyEmail !== undefined;
  if (canReply && (typeof replyEmail !== 'string' || replyEmail.length > 254 || /[\r\n]/.test(replyEmail))) return 'invalid-email';
  const payload = {message};
  if (canReply) payload.replyEmail = replyEmail;
  if (hasImages) {
    if (hasLegacyImage && images !== undefined) return 'invalid-image';
    const attachments = hasLegacyImage ? [image] : images;
    if (!Array.isArray(attachments) || !attachments.length) return 'invalid-image';
    const safeAttachments = [];
    let totalBytes = 0;
    for (const attachment of attachments) {
      if (!attachment || !['image/png', 'image/jpeg'].includes(attachment.mimeType)) return 'invalid-image';
      const {mimeType, base64} = attachment;
      if (typeof base64 !== 'string' || !base64 || base64.length % 4 || base64.length > maxImageBase64Length) return 'invalid-image';
      const padding = base64.endsWith('==') ? 2 : Number(base64.endsWith('='));
      totalBytes += base64.length / 4 * 3 - padding;
      if (totalBytes > maxImagesBytes) return 'images-too-large';
      safeAttachments.push({mimeType, base64});
    }
    if (hasLegacyImage) payload.image = safeAttachments[0];
    else payload.images = safeAttachments;
  }
  const suffix = hasImages ? (hasLegacyImage ? '/image' : '/images') : canReply ? '/reply' : '';

  try {
    const response = await fetch(`${FEEDBACK_ENDPOINT}${suffix}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(hasImages ? 30000 : 15000),
    });
    if (response.status === 204) return 'sent';
    if (response.status === 429) return 'rate-limited';
    if (hasImages && (response.status === 404 || response.status === 424)) return 'image-unavailable';
    if (hasImages && response.status === 413) return 'images-too-large';
    if (hasImages && response.status === 400) return 'invalid-attachment';
    if (canReply && (response.status === 404 || response.status === 424)) return 'reply-unavailable';
    if (canReply && response.status === 400) return 'invalid-email';
  } catch {
    // Older deployments reject the new routes' preflight without CORS headers.
    if (hasImages) return 'image-unavailable';
    if (canReply) return 'reply-unavailable';
  }
  return 'failed';
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url) return;
  const url = new URL(sender.url);
  const isReader = sender.tab && sender.frameId === 0 &&
    url.origin === 'https://weread.qq.com' && url.pathname.startsWith('/web/reader/');
  const isPopup = sender.url === chrome.runtime.getURL('src/popup.html');

  let apiRequest;
  if (isPopup) {
    if (message?.type === 'jujian-weread-connect') apiRequest = jujianWeReadApi.connect(message.key, message.remember);
    if (message?.type === 'jujian-weread-remember') apiRequest = jujianWeReadApi.setRemembered(message.remember);
    if (message?.type === 'jujian-weread-disconnect') apiRequest = jujianWeReadApi.disconnect();
    if (message?.type === 'jujian-weread-status') apiRequest = jujianWeReadApi.status();
  }
  if (isReader && message?.type === 'jujian-weread-stats' &&
      typeof message.readerPath === 'string' && /^\/web\/reader\/[\w-]{1,430}\/?$/.test(message.readerPath)) {
    apiRequest = sender.tab.incognito ? Promise.resolve({status: 'incognito'}) : jujianWeReadApi.readStats(message.bookId);
  }
  if (apiRequest) {
    apiRequest.then(reply, () => reply({status: 'unavailable'}));
    return true;
  }

  if (message?.type === 'submit-feedback' &&
      (isReader || isPopup)) {
    submitFeedback(message).then(reply);
    return true;
  }
  if (message?.type !== 'open-mini-reader' || !isReader) return;

  chrome.windows.create({
    url: url.href,
    type: 'popup',
    width: 540,
    height: 740,
    focused: true,
    incognito: sender.tab.incognito,
  }).then(
    window => reply(Boolean(window)),
    () => reply(false),
  );
  return true;
});
