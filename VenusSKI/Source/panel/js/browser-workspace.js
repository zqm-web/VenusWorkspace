// The top-level browser window owns the socket and its engine lease.
(() => {
  if (location.protocol !== 'http:' || window.VenusHarken) return;
  const inSki = location.pathname === '/ski/workspace.html';
  const skiView = ['/ski/engine.html','/sounddesign/embedded.html','/randomcontainer/embedded.html','/xy/embedded.html'].includes(location.pathname);
  if (window.chrome?.webview && !inSki && !skiView) return;
  if (window.parent !== window && !inSki) {
    window.VenusHarken = window.parent.VenusHarken;
    return;
  }
  const key = 'harken-engine-web-session';
  const fragment = location.hash.slice(1);
  if (fragment) {
    if (!inSki) localStorage.setItem(key, fragment);
    history.replaceState(null, '', location.pathname + location.search);
  }
  const socket = new WebSocket('ws://' + location.host + '/control');
  const pending = [];
  const listeners = new Set();
  let state = null, disconnected = '', authenticated = false;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {}); // Authentication may fail before a tool issues its first call.

  function notify(action) {
    for (const fn of listeners) {
      try { fn(state, disconnected, action); } catch (error) { console.error(error); }
    }
  }
  async function request(action, fields = {}) {
    await ready;
    if (disconnected || socket.readyState !== WebSocket.OPEN) throw Error(disconnected || '本机服务已断开。');
    return new Promise((resolve, reject) => {
      socket.send(JSON.stringify({action, ...fields}));
      pending.push({action, resolve, reject});
    });
  }
  function disconnect(reason) {
    if (disconnected) return;
    disconnected = reason;
    state = null;
    clearInterval(timer);
    rejectReady(Error(reason));
    for (const call of pending.splice(0)) call.reject(Error(reason));
    notify('disconnect');
  }
  socket.onopen = () => socket.send(JSON.stringify(inSki ? {panelTicket:fragment} : {token:localStorage.getItem(key) || ''}));
  socket.onmessage = event => {
    if (disconnected) return;
    try {
      const reply = JSON.parse(event.data);
      if (!reply.state || !reply.state.selected || (authenticated && !pending.length)) throw Error();
      Object.freeze(reply.state.selected);
      if (reply.state.active) Object.freeze(reply.state.active);
      state = Object.freeze(reply.state);
      // The bridge sends a welcome snapshot, then one ordered reply per command.
      const call = authenticated ? pending.shift() : null;
      authenticated = true;
      if (inSki && !call) parent.postMessage('venus-prolayer-ready', '*');
      resolveReady();
      if (call) {
        if (reply.error) call.reject(Error(reply.error));
        else if (Object.hasOwn(reply, 'result')) call.resolve(reply.result);
        else call.resolve(call.action === 'audition' ? reply.audition : state);
      }
      notify(call?.action || 'connect');
    } catch {
      disconnect('无法识别引擎服务的响应。');
      socket.close();
    }
  };
  socket.onclose = event => {
    if (inSki) parent.postMessage(event.code === 1012 ? 'venus-workbench-updating' : 'venus-prolayer-disconnected', '*');
    else if (event.code === 1012) {
      // A replacement on the same origin inherits this browser's session.
      const reconnect = async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 200));
          try {
            if ((await fetch('/ready', {cache:'no-store'})).ok) { location.reload(); return; }
          } catch {}
        }
      };
      reconnect();
    }
    disconnect(inSki ? '声音库连接已断开。' : event.code === 1008
      ? '请双击 VenusWorkspace.vbs，在当前浏览器打开面板。'
      : '本机服务已断开。请双击 VenusWorkspace.vbs 重新打开。');
  };
  window.VenusHarken = Object.freeze({
    status: () => request('status'),
    acquire: () => request('acquire'),
    release: () => request('release'),
    audition: () => request('audition'),
    selectHost: path => request('select', {path}),
    soundDesign: (op, args) => request('soundDesign', {op, args}),
    xyPerformance: (op, args = {}) => request('xyPerformance', {op, args}),
    randomContainer: (op, args = {}) => request('randomContainer', {op, args}),
    subscribe(fn) {
      fn(state, disconnected, 'snapshot');
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  });
  const poll = () => {
    if (authenticated && !disconnected && !document.hidden && !pending.length) request('status').catch(() => {});
  };
  const timer = setInterval(poll, 900);
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('pagehide', () => { disconnect('窗口已关闭。'); socket.close(); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  window.addEventListener('hashchange', () => { if (location.hash.length > 1) location.reload(); });
})();

// Ordinary browsers share the real panel HTML and tool registry with WebView2.
(() => {
  const stage = document.getElementById('tool-stage');
  if (!stage || window.chrome?.webview) return;
  document.documentElement.classList.add('browser-workspace');
  document.querySelector('.hd-status span').textContent = '浏览器预览 · Nuendo 未连接';
  const view = document.getElementById('harken-engine-card');
  if (location.protocol === 'http:') {
    document.querySelector('#sound-design-card iframe').src = '/sounddesign/';
    const randomFrame = document.querySelector('#random-container-card iframe');
    if (randomFrame) randomFrame.src = '/randomcontainer/';
    const xyCard = document.getElementById('xy-performance-card');
    const xyFrame = xyCard?.querySelector('iframe');
    if (xyFrame) {
      function syncXY() {
        if (xyCard.classList.contains('on') && xyCard.closest('#tabp-tools').classList.contains('on')) {
          if (!xyFrame.hasAttribute('src')) xyFrame.src = '/xy/';
        } else if (xyFrame.hasAttribute('src')) {
          xyFrame.contentWindow.postMessage({type:'xy-deactivate'}, location.origin);
        }
      }
      const observer = new MutationObserver(syncXY);
      for (const node of [xyCard, xyCard.closest('#tabp-tools')]) {
        observer.observe(node, {attributes:true, attributeFilter:['class']});
      }
      syncXY();
    }
    view.querySelector('iframe').src = '/';
  } else {
    document.getElementById('sound-design-card').remove();
    document.getElementById('random-container-card')?.remove();
    document.getElementById('xy-performance-card')?.remove();
    const token = location.hash.slice(1);
    if (token) history.replaceState(null, '', location.pathname + location.search);
    // A previous bridge may still own an active engine. Keep its window alive.
    const link = document.createElement('a');
    link.className = 'tv-btn browser-engine-link';
    link.href = 'http://127.0.0.1:48765/' + (token ? '#' + token : '');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '打开 Harken 引擎';
    view.replaceChildren(link);
  }
})();
