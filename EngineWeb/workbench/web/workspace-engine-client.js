// Each installed tool iframe owns one authenticated EngineWeb connection.
(() => {
  if (window.VenusHarken) return;
  const fragment = location.hash.slice(1);
  history.replaceState(null, '', location.pathname + location.search);
  const socket = new WebSocket('ws://' + location.host + '/control');
  const pending = [];
  const listeners = new Set();
  const parentOrigin = 'http://127.0.0.1:' + new URLSearchParams(location.search).get('workspace');
  let toolVisible = true;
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
  const auditions = new Set();
  async function auditionRequest(action, fields) {
    // Keep the tool's control connection free for release, editing and saving while a sound plays.
    const ticket = await request('auditionTicket');
    const preview = new WebSocket(socket.url);
    auditions.add(preview);
    try {
      return await new Promise((resolve, reject) => {
        let admitted = false;
        preview.onopen = () => preview.send(JSON.stringify({panelTicket:ticket}));
        preview.onclose = () => reject(Error('试听连接已关闭。'));
        preview.onmessage = event => {
          try {
            const reply = JSON.parse(event.data);
            if (reply.error) throw Error(reply.error);
            if (!reply.state?.selected) throw Error('无法识别试听连接的响应。');
            if (admitted) resolve(reply.audition);
            else {
              admitted = true;
              preview.send(JSON.stringify({action, ...fields}));
            }
          } catch (error) { reject(error); }
        };
      });
    } finally {
      auditions.delete(preview);
      preview.close();
    }
  }
  function disconnect(reason) {
    if (disconnected) return;
    disconnected = reason;
    for (const preview of auditions) preview.close();
    state = null;
    clearInterval(timer);
    rejectReady(Error(reason));
    for (const call of pending.splice(0)) call.reject(Error(reason));
    notify('disconnect');
  }
  socket.onopen = () => socket.send(JSON.stringify({panelTicket:fragment}));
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
    if (event.code === 1012) parent.postMessage({type:'workspace-engine-reconnect'}, parentOrigin);
    disconnect('引擎连接已断开。');
  };
  window.VenusHarken = Object.freeze({
    get visible() { return toolVisible && !document.hidden; },
    status: () => request('status'),
    acquire: () => request('acquire'),
    release: () => request('release'),
    audition: () => auditionRequest('audition', {}),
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
    if (authenticated && !disconnected && window.VenusHarken.visible && !pending.length) request('status').catch(() => {});
  };
  const timer = setInterval(poll, 900);
  function visibilityChanged() {
    window.dispatchEvent(new Event('workspace-tool-visibility'));
    poll();
  }
  window.addEventListener('message', event => {
    if (event.source !== parent || event.origin !== parentOrigin ||
        event.data?.type !== 'workspace-tool-visibility' || typeof event.data.visible !== 'boolean') return;
    if (event.data.visible === toolVisible) return;
    toolVisible = event.data.visible;
    visibilityChanged();
  });
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('pagehide', () => { disconnect('窗口已关闭。'); socket.close(); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  window.addEventListener('hashchange', () => { if (location.hash.length > 1) location.reload(); });
})();
