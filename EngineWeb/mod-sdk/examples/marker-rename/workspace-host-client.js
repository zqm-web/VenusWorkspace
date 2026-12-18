/* Workspace Mod Host API v1 client. Copy this file into your Mod package. */
(() => {
  'use strict';
  const token = new URLSearchParams(location.hash.slice(1)).get('venus-host-v1');
  const pending = new Map();
  let sequence = 0;
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== parent || data?.type !== 'venus:mod-host:v1:response' || data.token !== token) return;
    const job = pending.get(data.id);
    if (!job) return;
    pending.delete(data.id);
    clearTimeout(job.timer);
    if (typeof data.error === 'string') job.reject(Error(data.error));
    else job.resolve(data.result);
  });
  function request(operation, args) {
    if (!token || parent === window) return Promise.reject(Error('OPEN_IN_WORKSPACE'));
    const id = String(++sequence);
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(operation === 'markers.rename' ? 'WRITE_UNKNOWN' : 'TIMEOUT'));
      }, 180000);
      pending.set(id,{resolve,reject,timer});
      parent.postMessage({type:'venus:mod-host:v1:request',token,id,operation,args},'*');
    });
  }
  window.VenusModHost = Object.freeze({
    version:1,
    readSelectedMarkers: () => request('markers.read'),
    renameMarker: (ref, description) => request('markers.rename',{ref,description}),
  });
})();
