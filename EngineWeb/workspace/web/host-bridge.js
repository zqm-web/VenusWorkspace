'use strict';
(() => {
  if (parent === window) return;
  function expose(target, key, value) {
    Object.defineProperty(target, key, {value, configurable:false});
  }
  const token = document.head.querySelector('meta[name="workspace-host-proof"]');
  if (!token) {
    try { parent.venusAttachMod?.(document); } catch { /* No host across origins. */ }
    return;
  }
  if (!/^\/host\/[a-f0-9]{64}$/.test(location.pathname) || !/^[a-f0-9]{64}$/.test(token.content)) return;
  const channel = new MessageChannel();
  const callbacks = new Map();
  const values = new Map();
  const changes = new Set();
  let nextId = 0;
  let resolveSettings;
  const ready = new Promise(resolve => { resolveSettings = resolve; });
  const settings = Object.freeze({
    ready,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) {
      value = String(value);
      if (values.get(key) === value) return;
      values.set(key,value);
      channel.port1.postMessage({type:'setting', key, value});
      changed(key);
    },
    removeItem(key) {
      if (!values.delete(key)) return;
      channel.port1.postMessage({type:'setting', key, value:null});
      changed(key);
    }
  });
  function changed(key) {
    if (!changes.size) queueMicrotask(() => {
      const keys = [...changes]; changes.clear();
      notifySettings('venus-setting-changed', keys);
    });
    changes.add(key);
  }
  function notifySettings(type, keys) {
    for (const frame of document.querySelectorAll('#workspace-view iframe[data-host-frame="panel"]')) {
      const view = frame.contentDocument?.defaultView;
      if (view?.venusPanelBridge) view.dispatchEvent(new view.CustomEvent(type,{detail:keys}));
    }
    window.dispatchEvent(new CustomEvent(type,{detail:keys}));
  }
  function install(doc, current) {
    const view = doc.defaultView;
    const events = new EventTarget();
    function reply(callId, result) {
      if (current()) events.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({callId,result})}));
    }
    const bridge = Object.freeze({
      addEventListener:events.addEventListener.bind(events),
      removeEventListener:events.removeEventListener.bind(events),
      postMessage(raw) {
        if (!current()) return;
        const data = JSON.parse(raw);
        if (data.type === 'ipc') {
          const id = ++nextId;
          callbacks.set(id,result => reply(data.callId,result));
          channel.port1.postMessage({type:'ipc',id,capability:data.capability,params:data.params});
        } else if (doc === document || data.type === 'resize') channel.port1.postMessage(data);
      }
    });
    expose(view,'venusPanelBridge',bridge);
    expose(view,'venusPanelSettings',settings);
  }
  install(document, () => true);
  expose(window,'venusAttachMod',doc => {
    const view = doc.defaultView;
    const frame = view?.frameElement;
    const current = () => frame?.parentNode === document.getElementById('workspace-view') &&
      frame.dataset.hostFrame === 'panel' && frame.contentDocument === doc &&
      view.location.origin === location.origin && view.location.pathname === '/mod/' + frame.dataset.id;
    if (current() && !view.venusPanelBridge) install(doc,current);
  });
  channel.port1.onmessage = ({data}) => {
    if (data.type === 'ready') {
      for (const [key, value] of Object.entries(data.preferences || {})) values.set(key,value);
      resolveSettings();
      notifySettings('venus-settings-ready');
      return;
    }
    const settle = callbacks.get(data.id);
    if (settle) { callbacks.delete(data.id); settle(data.result); }
  };
  parent.postMessage({type:'venus-workspace-connect', proof:token.content}, '*', [channel.port2]);
  token.remove();
  window.addEventListener('pagehide', () => { callbacks.clear(); channel.port1.close(); });
})();
