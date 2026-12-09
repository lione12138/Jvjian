const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const workerSource = fs.readFileSync(path.join(__dirname, '../feedback-worker/index.js'), 'utf8');
const scriptSource = fs.readFileSync(path.join(__dirname, '../feedback-worker/Code.gs'), 'utf8');
const token = 'fixture-token';
const recipient = 'developer@example.test';
const replyEmail = 'reader.name+test@example.test';
const screenshot = {
  mimeType: 'image/png',
  base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/+3kAAAAASUVORK5CYII=',
};
const frameImages = value => 'multi-images-v1\n' + JSON.stringify(token) + '\n' + JSON.stringify(value);

function appsScript(sendMail = () => {}) {
  const mail = [];
  const execute = vm.runInNewContext(`${scriptSource}\ndoPost`, {
    Utilities: {
      getUuid: randomUUID,
      base64Decode: value => Array.from(Buffer.from(value, 'base64'), byte => byte > 127 ? byte - 256 : byte),
      base64Encode: bytes => Buffer.from(bytes).toString('base64'),
      newBlob: (bytes, mimeType, name) => ({base64: Buffer.from(bytes).toString('base64'), mimeType, name}),
      zip: (files, name) => ({files, name, mimeType: 'application/zip'}),
    },
    ContentService: {
      MimeType: {JSON: 'application/json'},
      createTextOutput: text => ({setMimeType: () => text}),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => ({FEEDBACK_TOKEN: token, FEEDBACK_TO: recipient})[key],
      }),
    },
    MailApp: {
      sendEmail(to, subject, body, options) {
        sendMail();
        mail.push({to, subject, body, options: structuredClone(options)});
      },
    },
  });
  return {
    mail,
    post: data => JSON.parse(execute({postData: {
      contents: typeof data === 'string' ? data : JSON.stringify({token, ...data}),
    }})),
  };
}

test('all submitted screenshots are delivered in order with an optional reply address', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const images = [{...screenshot, filename: 'private.png'}, screenshot, screenshot];
  assert.equal((await worker.post('/feedback/images', {message: '', images, replyEmail})).status, 204);
  assert.deepEqual(worker.uploads, [frameImages({message: '', images, replyEmail})]);
  assert.equal(receiver.mail[0].options.replyTo, replyEmail);
  assert.equal(receiver.mail[0].body, '用户提交了 3 张反馈图片。');
  assert.deepEqual(receiver.mail[0].options.attachments,
    [1, 2, 3].map(n => ({...screenshot, name: 'screenshot-' + n + '.png'})));
});

test('more than 250 screenshots are grouped in one attachment without losing any images', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const images = Array(251).fill(screenshot);
  assert.equal((await worker.post('/feedback/images', {message: '多张截图', images})).status, 204);
  const attachments = receiver.mail[0].options.attachments;
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].name, 'screenshots.zip');
  assert.deepEqual(attachments[0].files, images.map((image, index) =>
    ({...image, name: 'screenshot-' + (index + 1) + '.png'})));
});

test('multi-image submissions enforce total size and reject invalid entries in both services', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const bytes = Buffer.alloc(768 * 1024);
  Buffer.from(screenshot.base64, 'base64').copy(bytes);
  const large = {...screenshot, base64: bytes.toString('base64')};
  // 8 images are 6 MiB. One more tiny screenshot exceeds the combined limit.
  const images = [...Array(8).fill(large), screenshot];
  assert.equal((await worker.post('/feedback/images', {message: '', images})).status, 413);
  const oversized = {sent: false, attachmentsSet: 0, replyToSet: false, error: 'size-limit'};
  assert.deepEqual(receiver.post(frameImages({message: '', images})), oversized);

  const invalidSubmission = {...oversized, error: 'invalid-submission'};
  for (const invalid of [[], [null], [screenshot, {mimeType: 'image/png', base64: 'abcd'}], {}]) {
    assert.equal((await worker.post('/feedback/images', {message: '', images: invalid})).status, 400);
    assert.deepEqual(receiver.post(frameImages({message: '', images: invalid})), invalidSubmission);
  }
  assert.equal((await worker.post('/feedback/image', {message: '', image: screenshot, images: [screenshot]})).status, 400);
  const relayCount = worker.uploads.length;
  assert.equal((await worker.post('/feedback/images', {
    message: '', images, pad: 'a'.repeat(1024 * 1024),
  })).status, 413);
  assert.equal(worker.uploads.length, relayCount);
  assert.deepEqual(receiver.post(frameImages({message: '', images: [screenshot]}) + ', "message":"bypass"'), invalidSubmission);
  assert.equal(receiver.mail.length, 0);
});

test('the multi-image path rejects legacy or incomplete attachment acknowledgments', async () => {
  const request = {message: '截图', images: [screenshot, screenshot]};
  const legacy = feedbackWorker(payload => {
    assert.throws(() => JSON.parse(payload), SyntaxError);
    return {sent: false};
  });
  assert.equal((await legacy.post('/feedback/images', request)).status, 424);
  const partial = feedbackWorker(() => ({sent: true, attachmentsSet: 0, replyToSet: false}));
  assert.equal((await partial.post('/feedback/images', request)).status, 503);
});

function feedbackWorker(receiver) {
  const uploads = [];
  const {fetch: handle} = vm.runInNewContext(workerSource.replace('export default {', 'globalThis.worker = {') + '\nworker', {
    URL, TextDecoder, Response, AbortSignal, Blob, atob, btoa,
    fetch: async (url, {body}) => {
      const payload = typeof body === 'string' ? JSON.parse(body) : await body.text();
      uploads.push(payload);
      return Response.json(receiver(payload));
    },
  });
  const limiter = {limit: async () => ({success: true})};
  const env = {
    APPS_SCRIPT_URL: 'https://example.test/exec',
    FEEDBACK_TOKEN: token,
    SENDER_LIMIT: limiter,
    FEEDBACK_LIMIT: limiter,
  };
  return {
    uploads,
    post: (url, data) => handle(new Request('https://example.test' + url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'Origin': 'chrome-extension://' + 'a'.repeat(32)},
      body: JSON.stringify(data),
    }), env),
  };
}

test('anonymous feedback preserves the legacy payload and contains no Reply-To', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const response = await worker.post('/feedback', {message: '匿名反馈'});
  assert.equal(response.status, 204);
  assert.deepEqual(worker.uploads, [{token, message: '匿名反馈'}]);
  assert.equal(receiver.mail[0].to, recipient);
  assert.equal(receiver.mail[0].body, '匿名反馈');
  assert.equal(receiver.mail[0].options.replyTo, undefined);
});

test('opted-in feedback sends to the configured developer and replies to the provided mailbox', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const response = await worker.post('/feedback/reply', {message: '可以联系我', replyEmail, to: 'ignored@example.test'});
  assert.equal(response.status, 204);
  assert.deepEqual(worker.uploads, [{token, replyMessage: '可以联系我', replyEmail}]);
  assert.equal(receiver.mail[0].to, recipient);
  assert.equal(receiver.mail[0].body, '可以联系我');
  assert.equal(receiver.mail[0].options.replyTo, replyEmail);
  await worker.post('/feedback/reply', {message: '另一条反馈', replyEmail: 'another@example.test'});
  assert.notEqual(receiver.mail[0].subject, receiver.mail[1].subject);
});

test('a legacy Apps Script rejects opted-in feedback without sending an anonymous copy', async () => {
  let anonymousEmails = 0;
  const worker = feedbackWorker(payload => {
    if (payload.message) anonymousEmails++;
    return {sent: Boolean(payload.message)};
  });
  assert.equal((await worker.post('/feedback/reply', {message: '可以联系我', replyEmail})).status, 424);
  assert.equal(anonymousEmails, 0);
  assert.equal((await worker.post('/feedback', {message: '匿名反馈'})).status, 204);
  assert.equal(anonymousEmails, 1);
});

test('address lists, header injection, and email in anonymous mode fail at both boundaries', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  for (const value of [null, '', 'x@example.test\r\nBcc: y@example.test', 'x@example.test\r\n', 'x@example.test,y@example.test',
    'Reader <x@example.test>', 'x..y@example.test', ['x@example.test']]) {
    assert.equal((await worker.post('/feedback/reply', {message: '反馈', replyEmail: value})).status, 400);
    assert.deepEqual(receiver.post({replyMessage: '反馈', replyEmail: value}), {sent: false, replyToSet: false});
  }
  assert.equal((await worker.post('/feedback', {message: '反馈', replyEmail})).status, 400);
  assert.deepEqual(receiver.post({message: '反馈', replyEmail}), {sent: false});
  assert.equal(worker.uploads.length, 0);
  assert.equal(receiver.mail.length, 0);
});

test('Apps Script only acknowledges a reply address after MailApp succeeds', async () => {
  const receiver = appsScript(() => { throw new Error('fixture mail delivery error'); });
  const worker = feedbackWorker(receiver.post);
  assert.equal((await worker.post('/feedback/reply', {message: '反馈', replyEmail})).status, 503);
  assert.equal(receiver.mail.length, 0);
});

test('anonymous and reply-enabled screenshots arrive as attachments with a fixed recipient and file name', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const image = {...screenshot, name: 'personal-filename.png'};
  assert.equal((await worker.post('/feedback/image', {message: '  匿名截图  ', image})).status, 204);
  assert.equal((await worker.post('/feedback/image', {message: '带邮箱截图', replyEmail, image})).status, 204);
  assert.deepEqual(worker.uploads, [
    {token, imageMessage: '匿名截图', image: screenshot},
    {token, imageMessage: '带邮箱截图', image: screenshot, replyEmail},
  ]);
  for (const [index, email] of receiver.mail.entries()) {
    assert.equal(email.to, recipient);
    assert.equal(email.options.replyTo, index === 0 ? undefined : replyEmail);
    assert.deepEqual(email.options.attachments, [{...screenshot, name: 'screenshot.png'}]);
  }
});

test('old relays cannot acknowledge an attachment or downgrade the message to text-only', async () => {
  let textOnlyEmails = 0;
  const legacy = feedbackWorker(payload => {
    if (payload.message || payload.replyMessage) textOnlyEmails++;
    return {sent: false};
  });
  assert.equal((await legacy.post('/feedback/image', {message: '含截图', replyEmail, image: screenshot})).status, 424);
  assert.equal(textOnlyEmails, 0);

  const missingReplyAcknowledgment = feedbackWorker(() => ({sent: true, attachmentSet: true}));
  assert.equal((await missingReplyAcknowledgment.post('/feedback/image', {message: '含截图', image: screenshot, replyEmail})).status, 424);
});

test('a screenshot can be submitted without text while text-only submissions still require a message', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  assert.equal((await worker.post('/feedback/image', {message: '   ', image: screenshot})).status, 204);
  assert.equal(receiver.mail[0].body, '用户提交了一张反馈图片。');
  assert.deepEqual(receiver.mail[0].options.attachments, [{...screenshot, name: 'screenshot.png'}]);
  assert.equal((await worker.post('/feedback', {message: ' '})).status, 400);
  assert.equal((await worker.post('/feedback/reply', {message: ' ', replyEmail})).status, 400);
  assert.equal(receiver.mail.length, 1);
});

test('the image route rejects invalid MIME types, spoofed signatures, noncanonical base64, and malformed mode', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const badImages = [
    null,
    {...screenshot, mimeType: 'image/svg+xml'},
    {...screenshot, mimeType: 'image/jpeg'},
    {...screenshot, base64: screenshot.base64.replace('iVBOR', 'iVBO=')},
    {...screenshot, base64: screenshot.base64.replace(/I=$/, 'J=')},
    {...screenshot, base64: `${screenshot.base64}\r\n  `},
  ];
  for (const image of badImages) {
    assert.equal((await worker.post('/feedback/image', {message: '含截图', image})).status, 400);
    assert.deepEqual(receiver.post({imageMessage: '含截图', image}), {sent: false, attachmentSet: false});
  }
  for (const [url, contact] of [['/feedback', {}], ['/feedback/reply', {replyEmail}]]) {
    assert.equal((await worker.post(url, {message: '含截图', image: screenshot, ...contact})).status, 400);
  }
  assert.equal((await worker.post('/feedback/image', {message: '含截图', image: screenshot, replyEmail: ''})).status, 400);
  assert.equal(worker.uploads.length, 0);
  assert.equal(receiver.mail.length, 0);
});

test('size limits reject oversized attachments separately from oversized request bodies', async () => {
  const receiver = appsScript();
  const worker = feedbackWorker(receiver.post);
  const oversized = Buffer.alloc(768 * 1024 + 1);
  Buffer.from(screenshot.base64, 'base64').copy(oversized);
  const image = {...screenshot, base64: oversized.toString('base64')};
  assert.equal((await worker.post('/feedback/image', {message: '含截图', image})).status, 400);
  assert.deepEqual(receiver.post({imageMessage: '含截图', image}), {sent: false, attachmentSet: false});
  assert.equal((await worker.post('/feedback/image', {message: '含截图', image, unused: 'x'.repeat(13000)})).status, 413);
  assert.equal(worker.uploads.length, 0);
  assert.equal(receiver.mail.length, 0);
});

test('Apps Script only acknowledges an attachment after MailApp succeeds', async () => {
  const receiver = appsScript(() => { throw new Error('fixture mail delivery error'); });
  const worker = feedbackWorker(receiver.post);
  assert.equal((await worker.post('/feedback/image', {message: '含截图', image: screenshot})).status, 503);
  assert.equal(receiver.mail.length, 0);
});
