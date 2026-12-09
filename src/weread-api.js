'use strict';

const jujianWeReadApi = (() => {
  const gateway = 'https://i.weread.qq.com/api/agent/gateway';
  const gatewayAccess = {origins: ['https://i.weread.qq.com/*']};
  const sessionKey = 'wereadApiKey';
  const rejectedKey = 'wereadApiKeyRejected';
  const credentialDatabase = 'jujian-credentials';
  const credentialStore = 'credentials';
  const resultCache = new Map();
  const pending = new Map();
  let generation = 0;
  let changes = Promise.resolve();

  function changeConnection(change) {
    const result = changes.then(change);
    changes = result.catch(() => {});
    return result;
  }

  function reset() {
    generation++;
    for (const {controller} of pending.values()) controller.abort();
    pending.clear();
    resultCache.clear();
  }

  async function notifyConnectionChange() {
    await chrome.storage.local.set({wereadConnectionRevision: crypto.randomUUID()});
  }

  // Extension-origin IndexedDB is separate from the reading page's storage.
  async function rememberedKey(operation, key) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(credentialDatabase, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(credentialStore);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(credentialStore, operation === 'get' ? 'readonly' : 'readwrite');
        const store = transaction.objectStore(credentialStore);
        const request = operation === 'put' ? store.put(key, sessionKey) : store[operation](sessionKey);
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  async function readConnection() {
    const saved = await chrome.storage.session.get([sessionKey, rejectedKey]);
    if (saved[rejectedKey]) return {status: 'invalid-key'};
    const key = await rememberedKey('get');
    if (key) return {status: 'connected', key, remembered: true};
    if (saved[sessionKey]) return {status: 'connected', key: saved[sessionKey], remembered: false};
    return {status: 'disconnected'};
  }

  async function saveConnection(key, remember) {
    if (remember) {
      await rememberedKey('put', key);
      await chrome.storage.session.remove([sessionKey, rejectedKey]);
    } else {
      await chrome.storage.session.set({[sessionKey]: key, [rejectedKey]: false});
      await rememberedKey('delete');
    }
  }

  async function clearConnection(rejected = false) {
    reset();
    await rememberedKey('delete');
    await chrome.storage.session.remove(sessionKey);
    if (rejected) await chrome.storage.session.set({[rejectedKey]: true});
    else await chrome.storage.session.remove(rejectedKey);
    await notifyConnectionChange();
  }

  chrome.permissions.onRemoved.addListener(({origins}) => {
    if (origins?.includes(gatewayAccess.origins[0])) {
      changeConnection(async () => {
        if (!await chrome.permissions.contains(gatewayAccess) && (await readConnection()).status !== 'disconnected') {
          await clearConnection();
        }
      });
    }
  });

  async function status() {
    await changes;
    if (!await chrome.permissions.contains(gatewayAccess)) return {status: 'permission-required'};
    const {status, remembered} = await readConnection();
    return {status, remembered};
  }

  function connect(value, remember) {
    const key = typeof value === 'string' ? value.trim() : '';
    return changeConnection(async () => {
      if (key.length > 256 || !/^wrk-[A-Za-z0-9_-]+$/.test(key)) return {status: 'invalid-key'};
      if (!await chrome.permissions.contains(gatewayAccess)) return {status: 'permission-required'};
      reset();
      const remembered = remember === true;
      await saveConnection(key, remembered);
      await notifyConnectionChange();
      return {status: 'connected', remembered};
    });
  }

  function setRemembered(remember) {
    return changeConnection(async () => {
      if (!await chrome.permissions.contains(gatewayAccess)) return {status: 'permission-required'};
      const connection = await readConnection();
      if (connection.status !== 'connected') return {status: connection.status};
      const remembered = remember === true;
      if (connection.remembered !== remembered) {
        await saveConnection(connection.key, remembered);
        await notifyConnectionChange();
      }
      return {status: 'connected', remembered};
    });
  }

  function disconnect() {
    return changeConnection(async () => {
      await clearConnection();
      await chrome.permissions.remove(gatewayAccess);
      return {status: 'disconnected'};
    });
  }

  function formatNumber(value, max) {
    if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
    return Number.isFinite(value) && value >= 0 && value <= max ? value : null;
  }

  async function queryBook(bookId, key, signal) {
    const response = await fetch(gateway, {
      method: 'POST',
      headers: {'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({api_name: '/book/getprogress', bookId, skill_version: '1.0.6'}),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
    if (response.status === 401 || response.status === 403) return {status: 'invalid-key'};
    if (response.status === 429) return {status: 'rate-limited'};
    if (!response.ok) return {status: 'unavailable'};

    let data = await response.json();
    for (let depth = 0; depth < 3 && data && typeof data === 'object'; depth++) {
      if (data.errcode !== undefined && data.errcode !== 0 && data.errcode !== '0') {
        if ([-2010, 401, 403].includes(Number(data.errcode))) return {status: 'invalid-key'};
        if (data.errcode === 429 || data.errcode === '429') return {status: 'rate-limited'};
        return {status: 'unavailable'};
      }
      if (data.book) {
        if (String(data.bookId) !== bookId) return {status: 'unavailable'};
        const progress = formatNumber(data.book.progress, 100);
        // Match the web reader's cumulative reading value. The separate
        // recordReadingTime can be zero while the book has hours of reading.
        const readingSeconds = formatNumber(data.book.readingTime, Number.MAX_SAFE_INTEGER);
        if (progress !== null || readingSeconds !== null) return {status: 'ok', progress, readingSeconds};
        return {status: 'no-data'};
      }
      data = data.data ?? data.result;
    }
    return {status: 'unavailable'};
  }

  async function readStats(bookId) {
    await changes;
    const currentGeneration = generation;
    const connection = await readConnection();
    if (connection.status !== 'connected') return {status: connection.status};
    if (!await chrome.permissions.contains(gatewayAccess)) return {status: 'permission-required'};
    if (currentGeneration !== generation) return {status: 'disconnected'};
    if (typeof bookId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(bookId)) return {status: 'unsupported-book'};

    const cached = resultCache.get(bookId);
    if (cached && cached.until > Date.now()) return cached.result;
    if (pending.has(bookId)) return pending.get(bookId).result;
    if (pending.size >= 4) return {status: 'rate-limited'};

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    const result = queryBook(bookId, connection.key, signal).catch(() => ({status: 'unavailable'}))
      .then(async value => {
        if (generation !== currentGeneration) return {status: 'disconnected'};
        if (value.status === 'invalid-key') {
          return changeConnection(async () => {
            if (generation !== currentGeneration) return {status: 'disconnected'};
            await clearConnection(true);
            return value;
          });
        }
        if (resultCache.size >= 32) resultCache.delete(resultCache.keys().next().value);
        resultCache.set(bookId, {result: value, until: Date.now() + 55000});
        return value;
      }).finally(() => {
        if (pending.get(bookId)?.controller === controller) pending.delete(bookId);
      });
    pending.set(bookId, {controller, result});
    return result;
  }

  return {connect, disconnect, setRemembered, status, readStats};
})();
