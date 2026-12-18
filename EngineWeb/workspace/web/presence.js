'use strict';
(() => {
  let controller;
  const revisions = new BroadcastChannel('workspace-service-revision');
  const changed = () => document.dispatchEvent(new Event('workspace:revision'));
  revisions.onmessage = changed;
  function connect() {
    controller = new AbortController();
    const {signal} = controller;
    function keepOpen() {
      if (signal.aborted) return;
      const stream = new EventSource('/workspace-presence');
      stream.addEventListener('revision', () => {
        revisions.postMessage('changed');
        changed();
      });
      return new Promise(resolve => signal.addEventListener('abort', () => {
        stream.close();
        resolve();
      }, {once:true}));
    }
    // One connection per origin also leaves HTTP slots free in multi-tab sessions.
    if (navigator.locks) {
      navigator.locks.request('workspace-presence', {signal}, keepOpen)
        .catch(error => { if (!signal.aborted) keepOpen(); });
    } else keepOpen();
  }
  connect();
  window.addEventListener('pagehide', () => controller.abort());
  window.addEventListener('pageshow', event => { if (event.persisted) connect(); });
})();
