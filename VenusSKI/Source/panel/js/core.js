// ── State ────────────────────────────────────────────────────────────────────
let selCapName = 'Transport Info';
let selCapMeta  = null;  // {category, command} when a Nuendo command is selected
let activeCat = '全部';
let searchQuery = '';
let pendingCalls = {};
let callSeq = 0;
let logs = [];
let chatHistory = [];  // multi-turn: [{role:'user'|'assistant', content:'...'}]
let projectContext = null;   // cached project snapshot text, injected into system prompt
let _lastProjectSnap = null; // raw snapshot object, used by project panel UI
let _lastSnapTime = null;
let _agentRunning = false;   // true while sendAgent loop is active — pauses background poller
let _eventPollTimer = null;  // setInterval handle for background POLL_CMOBJECT

// ── Nuendo commands state ─────────────────────────────────────────────────────
let activeMode = 'venus';       // 'venus' | 'nuendo'
let nuendoCmds = null;          // null=not loaded, object=loaded
let nuendoCmdsLoading = false;
let nuendoActiveCat = '全部';
let nuendoCmdIndex = [];        // flat array of {category, command} for onclick by index

// ── IPC bridge ────────────────────────────────────────────────────────────────
// `scope` names who started a call, so cancelling one activity (the Agent) leaves the calls of the
// project panel and the tools running.
const panelBridge = window.venusPanelBridge ||
  (window.location?.protocol === 'file:' && window === window.top ? window.chrome?.webview : undefined);
const panelSettings = window.venusPanelSettings || {
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: key => localStorage.removeItem(key)
};
const callScopes = {};
function callIPC(capability, params = {}, timeoutMs = 8000, scope = '') {
  if (!panelBridge)
    return Promise.resolve({success:false, error:'浏览器预览未连接 Nuendo', capability});
  return new Promise((resolve) => {
    const callId = String(++callSeq);
    const timer = setTimeout(() => {
      if (pendingCalls[callId]) {
        delete pendingCalls[callId];
        delete callScopes[callId];
        resolve({ success: false, error: 'ipc_timeout', capability });
      }
    }, timeoutMs);
    pendingCalls[callId] = (result) => { clearTimeout(timer); delete callScopes[callId]; resolve(result); };
    if (scope) callScopes[callId] = scope;
    panelBridge.postMessage(JSON.stringify({
      type: 'ipc', callId, capability, params
    }));
  });
}
function cancelIPC(scope, result) {
  for (const [callId, owner] of Object.entries(callScopes)) {
    if (owner !== scope || !pendingCalls[callId]) continue;
    const settle = pendingCalls[callId];
    delete pendingCalls[callId];
    try { settle(result); } catch (_) {}
  }
}

panelBridge?.addEventListener('message', e => {
  try {
    const d = JSON.parse(e.data);
    if (d.callId && pendingCalls[d.callId]) {
      pendingCalls[d.callId](d.result);
      delete pendingCalls[d.callId];
    }
  } catch (err) {
    const resEl = document.getElementById('qe-result');
    const raw = String(e.data ?? '').slice(0, 120);
    if (resEl) { resEl.textContent = 'RAW[' + raw + ']'; resEl.className = 'qe-result err'; }
    addLog('__MSG_ERR__', 'err=' + err.message + ' raw=' + raw);
  }
});

// ── Utils ─────────────────────────────────────────────────────────────────────
function now() { return new Date().toTimeString().slice(0, 8); }
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
