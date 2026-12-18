'use strict';
(() => {
  const frame = document.getElementById('workspace');
  const notice = document.getElementById('startup');
  const status = document.getElementById('status');
  const retry = document.getElementById('retry');
  const native = window === top && location.protocol === 'file:' && window.chrome?.webview;
  if (!native) {
    status.textContent = '请从 Nuendo 的 V 图标或 VenusWorkspace.vbs 打开工作区。';
    return;
  }
  const pending = new Map();
  let sequence = 0, origin, proof, port, timer, opening = false;
  const windowActions = new Set(['drag-start','resize-n','resize-nw','resize-ne','wnd-close','wnd-minimize','topmost','set-alpha','resize']);
  const settingKey = key => typeof key === 'string' && !/^venus_apikey_/i.test(key) && /^venus_[a-z0-9_.-]+$/i.test(key);
  function ipc(capability, params) {
    const callId = String(++sequence);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { pending.delete(callId); reject(Error('Nuendo 请求超时')); }, 60000);
      pending.set(callId, result => { clearTimeout(timeout); resolve(result); });
      native.postMessage(JSON.stringify({type:'ipc', capability, params, callId}));
    });
  }
  native.addEventListener('message', event => {
    let reply;
    try { reply = JSON.parse(event.data); } catch { return; }
    const settle = pending.get(reply.callId);
    if (settle) { pending.delete(reply.callId); settle(reply.result); }
  });
  function failed(message) {
    proof = null;
    port?.close();
    port = null;
    frame.hidden = true;
    frame.removeAttribute('src');
    notice.hidden = false;
    status.textContent = message;
    retry.hidden = false;
  }
  window.addEventListener('message', event => {
    if (!proof || !origin || event.origin !== origin || event.source !== frame.contentWindow ||
        event.data?.type !== 'venus-workspace-connect' || event.data.proof !== proof || event.ports.length !== 1) return;
    proof = null;
    clearTimeout(timer);
    const channel = port = event.ports[0];
    channel.onmessage = async ({data}) => {
      if (port !== channel || !data || typeof data !== 'object') return;
      if (data.type === 'setting') {
        if (!settingKey(data.key)) return;
        if (data.value === null) localStorage.removeItem(data.key);
        else if (typeof data.value === 'string') localStorage.setItem(data.key, data.value);
      } else if (data.type === 'ipc' && Number.isSafeInteger(data.id) && typeof data.capability === 'string') {
        let result;
        try { result = await ipc(data.capability, data.params); }
        catch (error) { result = {success:false,error:error.message}; }
        if (port === channel) channel.postMessage({id:data.id, result});
      } else if (windowActions.has(data.type)) {
        if (data.type === 'set-alpha' && !/^\d{1,3}$/.test(data.value)) return;
        if (data.type === 'resize' && (!Number.isInteger(data.delta) || Math.abs(data.delta) > 4096)) return;
        native.postMessage(JSON.stringify({type:data.type,value:data.value,delta:data.delta}));
      }
    };
    const preferences = Object.fromEntries(Object.keys(localStorage).filter(settingKey).map(key => [key,localStorage.getItem(key)]));
    channel.postMessage({type:'ready', preferences});
    notice.hidden = true;
    frame.hidden = false;
  });
  async function open() {
    if (opening) return;
    opening = true;
    retry.hidden = true;
    status.textContent = '正在打开 VenusWorkspace…';
    try {
      const deadline = performance.now() + 30000;
      let request = {toolId:'prolayer',request:{action:'openWorkspace'}};
      let result;
      while (true) {
        result = await ipc('Local Tool', request);
        if (!result?.localPending && !result?.starting) break;
        if (performance.now() >= deadline) throw Error('工作区启动超时。');
        request = result.localPending ? {action:'poll',localTicket:result.localTicket} :
          {toolId:'prolayer',request:{action:'openWorkspace'}};
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!result?.success) throw Error('无法打开工作区连接器。' + (result?.error || ''));
      const url = new URL(result.url);
      if (url.origin !== 'http://127.0.0.1:' + result.port || url.username || url.password ||
          url.search || url.hash || !/^\/host\/[0-9a-f]{64}$/.test(url.pathname) || !/^[0-9a-f]{64}$/.test(result.proof))
        throw Error('工作区连接器返回了无效的地址。');
      origin = url.origin;
      proof = result.proof;
      frame.src = url.href;
      timer = setTimeout(() => failed('工作区没有完成连接。'), 15000);
    } catch (error) { failed(error.message); }
    finally { opening = false; }
  }
  retry.onclick = open;
  document.getElementById('close').onclick = () => native.postMessage(JSON.stringify({type:'wnd-close'}));
  window.addEventListener('pagehide', () => { clearTimeout(timer); proof = null; port?.close(); });
  open();
})();
