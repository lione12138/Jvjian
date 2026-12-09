const maxFeedbackImageBytes = 768 * 1024;
const maxFeedbackImageBase64Length = 4 * Math.ceil(maxFeedbackImageBytes / 3);
const maxFeedbackImagesBytes = 6 * 1024 * 1024;
const maxFeedbackImagesBodyLength = 9 * 1024 * 1024;
const mailAttachmentsLimit = 250;
const multiImageEnvelope = 'multi-images-v1\n';

function validReplyEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /[\r\n]/.test(value)) return false;
  const [local] = value.split('@', 1);
  return local.length <= 64 &&
    /^[a-z\d!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z\d!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(value);
}

function feedbackImageBlob(image, name) {
  const {mimeType, base64} = image ?? {};
  if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') return null;
  if (typeof base64 !== 'string' || base64.length < 4 || base64.length > maxFeedbackImageBase64Length ||
      base64.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(base64.replace(/={1,2}$/, ''))) return null;
  const lastChunk = base64.slice(-4);
  if (Utilities.base64Encode(Utilities.base64Decode(lastChunk)) !== lastChunk) return null;
  const png = mimeType === 'image/png';
  const signature = png ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] : [0xff, 0xd8, 0xff];
  const bytes = Utilities.base64Decode(base64);
  if (bytes.length < signature.length || bytes.length > maxFeedbackImageBytes ||
      !signature.every((value, index) => (bytes[index] & 0xff) === value)) return null;
  return {blob: Utilities.newBlob(bytes, mimeType, name + (png ? '.png' : '.jpg')), bytes: bytes.length};
}

function feedbackTokenMatches(token, secret) {
  if (!secret || typeof token !== 'string' || token.length !== secret.length) return false;
  let difference = 0;
  for (let index = 0; index < secret.length; index++) {
    difference |= token.charCodeAt(index) ^ secret.charCodeAt(index);
  }
  return difference === 0;
}

function feedbackSubject(withReply) {
  // Keep submissions from different reply addresses in separate email threads.
  return withReply ? '句间 · 问题反馈（可回复） #' + Utilities.getUuid().slice(0, 12) : '句间 · 问题反馈';
}

function submitFeedbackImages(raw, secret, recipient) {
  const failure = error => ({sent: false, attachmentsSet: 0, replyToSet: false, error});
  let submission;
  try {
    const tokenEnd = raw.indexOf('\n', multiImageEnvelope.length);
    if (tokenEnd < 0 || tokenEnd > multiImageEnvelope.length + 1024 ||
        !feedbackTokenMatches(JSON.parse(raw.slice(multiImageEnvelope.length, tokenEnd)), secret)) {
      return failure('invalid-submission');
    }
    if (raw.length - tokenEnd - 1 > maxFeedbackImagesBodyLength) return failure('size-limit');
    submission = JSON.parse(raw.slice(tokenEnd + 1));
  } catch {
    return failure('invalid-submission');
  }
  if (!submission || Array.isArray(submission) || typeof submission !== 'object' ||
      Object.keys(submission).some(key => !['message', 'images', 'replyEmail'].includes(key))) {
    return failure('invalid-submission');
  }
  const {message, images, replyEmail} = submission;
  const withReply = replyEmail !== undefined;
  if (typeof message !== 'string' || message.trim().length > 2000 || !Array.isArray(images) || !images.length ||
      (withReply && !validReplyEmail(replyEmail))) return failure('invalid-submission');

  const attachments = [];
  let bytes = 0;
  try {
    for (const [index, item] of images.entries()) {
      if (typeof item?.base64 === 'string' && item.base64.length > maxFeedbackImageBase64Length) {
        return failure('size-limit');
      }
      const attachment = feedbackImageBlob(item, 'screenshot-' + (index + 1));
      if (!attachment) return failure('invalid-submission');
      bytes += attachment.bytes;
      if (bytes > maxFeedbackImagesBytes) return failure('size-limit');
      attachments.push(attachment.blob);
    }
    const options = {
      name: '句间反馈',
      attachments: attachments.length > mailAttachmentsLimit ? [Utilities.zip(attachments, 'screenshots.zip')] : attachments,
    };
    if (withReply) options.replyTo = replyEmail;
    MailApp.sendEmail(recipient, feedbackSubject(withReply), message.trim() ||
      '用户提交了 ' + attachments.length + ' 张反馈图片。', options);
    return {sent: true, attachmentsSet: attachments.length, replyToSet: withReply};
  } catch {
    return failure('send-failed');
  }
}

function doPost(event) {
  let withReply = false;
  let withImage = false;
  const result = sent => {
    const body = {sent};
    if (withReply) body.replyToSet = sent;
    if (withImage) body.attachmentSet = sent;
    return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
  };

  try {
    const raw = event?.postData?.contents;
    if (!raw) return result(false);
    const settings = PropertiesService.getScriptProperties();
    const secret = settings.getProperty('FEEDBACK_TOKEN');
    const recipient = settings.getProperty('FEEDBACK_TO');
    if (!secret || !recipient) return result(false);
    if (raw.startsWith(multiImageEnvelope)) {
      return ContentService.createTextOutput(JSON.stringify(submitFeedbackImages(raw, secret, recipient)))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (raw.length > 13000 + maxFeedbackImageBase64Length) return result(false);
    const {token, message, replyMessage, imageMessage, replyEmail, image, images} = JSON.parse(raw);
    if (images !== undefined || !feedbackTokenMatches(token, secret)) return result(false);
    withImage = imageMessage !== undefined;
    withReply = replyMessage !== undefined || (withImage && replyEmail !== undefined);
    if (withImage ? message !== undefined || replyMessage !== undefined : image !== undefined || raw.length > 13000) return result(false);
    if (withReply ? message !== undefined || !validReplyEmail(replyEmail) : replyEmail !== undefined) return result(false);
    const text = imageMessage ?? replyMessage ?? message;
    if (typeof text !== 'string' || (!withImage && !text.trim()) || text.length > 2000) return result(false);
    const options = { name: '句间反馈' };
    if (withReply) options.replyTo = replyEmail;
    if (withImage) {
      const attachment = feedbackImageBlob(image, 'screenshot');
      if (!attachment) return result(false);
      options.attachments = [attachment.blob];
    }
    MailApp.sendEmail(recipient, feedbackSubject(withReply), text.trim() || '用户提交了一张反馈图片。', options);
    return result(true);
  } catch {
    return result(false);
  }
}
