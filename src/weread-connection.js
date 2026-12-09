'use strict';

(() => {
  const gatewayAccess = {origins: ['https://i.weread.qq.com/*']};
  const byId = id => document.getElementById(id);
  const details = byId('weread-connection');
  const authorize = byId('weread-authorize');
  const form = byId('weread-connect-form');
  const keyEntry = byId('weread-key-entry');
  const keyField = byId('weread-key');
  const remember = byId('weread-remember');
  const connect = byId('weread-connect');
  const disconnect = byId('weread-disconnect');
  const notice = byId('weread-status');
  const statusText = {
    'invalid-key': 'API Key 无效或已失效，请检查后重新连接。',
    'permission-required': '请先允许访问微信读书接口。',
    unavailable: '暂时无法读取连接状态，请重试。',
  };
  let granted = false;
  let status = 'disconnected';
  let busy = false;

  function render(message) {
    const connected = status === 'connected';
    authorize.hidden = granted;
    form.hidden = !granted;
    keyEntry.hidden = connect.hidden = connected;
    disconnect.hidden = !granted || (!connected && status !== 'invalid-key');
    authorize.disabled = remember.disabled = disconnect.disabled = busy;
    keyField.disabled = connect.disabled = busy || connected;
    const connectedText = remember.checked ? '已在本浏览器记住 API Key。' : '已连接，仅在本次会话保留 API Key。';
    notice.textContent = message ?? (connected ? connectedText : statusText[status] ?? '');
  }

  function applyState(state) {
    const wasConnected = status === 'connected';
    status = state?.status || 'unavailable';
    if (status === 'connected' || wasConnected) remember.checked = state?.remembered === true;
    if (status === 'permission-required') granted = false;
  }

  async function run(message, action) {
    if (busy) return;
    busy = true;
    render(message);
    let result;
    try {
      result = await action();
    } catch {
      status = 'unavailable';
    } finally {
      busy = false;
      render(result);
    }
  }

  async function loadStatus() {
    const [hasPermission, state] = await Promise.all([
      chrome.permissions.contains(gatewayAccess),
      chrome.runtime.sendMessage({type: 'jujian-weread-status'}),
    ]);
    granted = hasPermission;
    applyState(state);
  }

  details.addEventListener('toggle', () => {
    if (details.open) run('正在读取连接状态…', loadStatus);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (details.open && area === 'local' && changes.wereadConnectionRevision) run('正在读取连接状态…', loadStatus);
  });

  authorize.addEventListener('click', () => run('等待浏览器授权…', async () => {
    // The browser prompt can close a toolbar popup. Ask before collecting a key.
    if (!await chrome.permissions.request(gatewayAccess)) return '未授予接口访问权限。';
    await loadStatus();
    return '已授权，可以填写 API Key。';
  }));

  form.addEventListener('submit', event => {
    event.preventDefault();
    const key = keyField.value.trim();
    if (busy || !granted || status === 'connected' || !key) return;
    const request = {type: 'jujian-weread-connect', key, remember: remember.checked};
    run('正在保存连接…', async () => {
      applyState(await chrome.runtime.sendMessage(request));
      if (status === 'connected') keyField.value = '';
    });
  });

  remember.addEventListener('change', () => {
    if (busy || !granted || status !== 'connected') return;
    const value = remember.checked;
    run('正在更新保存方式…', async () => {
      try {
        const reply = await chrome.runtime.sendMessage({type: 'jujian-weread-remember', remember: value});
        if (reply?.status && reply.status !== 'unavailable') {
          applyState(reply);
          return;
        }
      } catch {
        // Keep the active connection available if the storage request fails.
      }
      remember.checked = !value;
      return '暂时无法更改保存方式，请重试。';
    });
  });

  disconnect.addEventListener('click', () => run('正在断开连接…', async () => {
    const reply = await chrome.runtime.sendMessage({type: 'jujian-weread-disconnect'});
    applyState(reply);
    if (status !== 'disconnected') return;
    keyField.value = '';
    remember.checked = false;
    granted = await chrome.permissions.contains(gatewayAccess);
    return '已断开连接并清除密钥。';
  }));
})();
