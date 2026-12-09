const maxMessageLength = 2000;
const maxBodyBytes = 12500;
const maxImageBytes = 768 * 1024;
const maxImageBase64Length = 4 * Math.ceil(maxImageBytes / 3);
const maxImagesBodyBytes = 9 * 1024 * 1024;

function validReplyEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /[\r\n]/.test(value)) return false;
  const [local] = value.split('@', 1);
  return local.length <= 64 &&
    /^[a-z\d!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z\d!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(value);
}

function validImage(image) {
  const {mimeType, base64} = image ?? {};
  if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') return false;
  if (typeof base64 !== 'string' || base64.length < 4 || base64.length > maxImageBase64Length ||
      base64.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(base64.replace(/={1,2}$/, ''))) return false;
  const lastChunk = base64.slice(-4);
  if (btoa(atob(lastChunk)) !== lastChunk) return false;
  const signature = mimeType === 'image/png' ? '\x89PNG\r\n\x1a\n' : '\xff\xd8\xff';
  return atob(base64.slice(0, 12)).startsWith(signature);
}

async function readBody(body, maxBytes) {
  if (!body) return null;
  const reader = body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.byteLength > maxBytes) {
      await reader.cancel();
      throw new RangeError('Feedback body exceeds the limit');
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
}

function feedbackPayload(data, withImage, withReply) {
  if (typeof data?.message !== 'string') return null;
  const message = data.message.trim();
  if ((!message && !withImage) || message.length > maxMessageLength) return null;
  const { image, images, replyEmail } = data;
  if (images !== undefined) return null;
  if (withImage) {
    if (!validImage(image) || (replyEmail !== undefined && !validReplyEmail(replyEmail))) return null;
    const payload = {imageMessage: message, image: {mimeType: image.mimeType, base64: image.base64}};
    if (replyEmail !== undefined) payload.replyEmail = replyEmail;
    return payload;
  }
  if (image !== undefined) return null;
  if (!withReply) return replyEmail === undefined ? {message} : null;
  return validReplyEmail(replyEmail) ? {replyMessage: message, replyEmail} : null;
}

async function relayImages(body, env) {
  if (!body) return 400;
  const parts = ['multi-images-v1\n' + JSON.stringify(env.FEEDBACK_TOKEN) + '\n'];
  const reader = body.getReader();
  let bytes = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxImagesBodyBytes) {
      await reader.cancel();
      return 413;
    }
    parts.push(value);
  }
  if (!bytes) return 400;

  // Keep large image payloads as bytes on the Worker. Apps Script authenticates
  // the separate token line before parsing and validating the untrusted JSON.
  const sent = await fetch(env.APPS_SCRIPT_URL, {
    method: 'POST',
    body: new Blob(parts, {type: 'text/plain; charset=utf-8'}),
    signal: AbortSignal.timeout(25000),
  });
  if (!sent.ok) return 503;
  const result = await sent.json();
  if (!Number.isSafeInteger(result?.attachmentsSet) || typeof result?.replyToSet !== 'boolean') return 424;
  if (result.sent === true && result.attachmentsSet > 0) return 204;
  if (result.error === 'size-limit') return 413;
  if (result.error === 'invalid-submission') return 400;
  return 503;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const path = new URL(request.url).pathname;
    const withReply = path === '/feedback/reply';
    const withImage = path === '/feedback/image';
    const withImages = path === '/feedback/images';
    if (path !== '/feedback' && !withReply && !withImage && !withImages) return new Response(null, { status: 404 });
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return new Response(null, { status: 403 });
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const reply = status => new Response(null, { status, headers });
    if (request.method === 'OPTIONS') return reply(204);
    if (request.method !== 'POST') return reply(405);
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return reply(415);
    if (!env.APPS_SCRIPT_URL || !env.FEEDBACK_TOKEN) return reply(503);

    let feedback;
    if (!withImages) {
      try {
        const maxBytes = withImage ? maxBodyBytes + maxImageBase64Length : maxBodyBytes;
        const data = await readBody(request.body, maxBytes);
        feedback = feedbackPayload(data, withImage, withReply);
        if (!feedback) return reply(400);
      } catch (error) {
        return reply(withImage && error instanceof RangeError ? 413 : 400);
      }
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    try {
      if (!(await env.SENDER_LIMIT.limit({ key: ip })).success) return reply(429);
      if (!(await env.FEEDBACK_LIMIT.limit({ key: 'feedback' })).success) return reply(429);
      if (withImages) return reply(await relayImages(request.body, env));
      const sent = await fetch(env.APPS_SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: env.FEEDBACK_TOKEN, ...feedback }),
        signal: AbortSignal.timeout(12000),
      });
      if (!sent.ok) return reply(503);
      const result = await sent.json();
      const expectsReply = withReply || feedback.replyEmail !== undefined;
      if ((expectsReply && typeof result?.replyToSet !== 'boolean') ||
          (withImage && typeof result?.attachmentSet !== 'boolean')) return reply(424);
      if (result?.sent !== true || (expectsReply && !result.replyToSet) ||
          (withImage && !result.attachmentSet)) return reply(503);
      return reply(204);
    } catch {
      return reply(503);
    }
  },
};
