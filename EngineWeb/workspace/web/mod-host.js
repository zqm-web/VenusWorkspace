/* Broker for the versioned public Mod API. Never forwards a Mod-supplied IPC or HTTP request. */
(() => {
  'use strict';
  const frames = new WeakMap();
  const dialog = document.getElementById('mod-host-consent');
  const view = document.getElementById('workspace-view');
  const TRACKS = 'projects/active/tracks/marker-tracks';
  const REVISION = 'projects/active/revision';
  const fail = code => { throw Error(code); };
  let busy = false;
  const number = value => Number.isSafeInteger(value) && value >= 0;
  const uuid = () => crypto.randomUUID();
  function active(frame, state) {
    return frame.parentNode === view && !frame.hidden && !view.closest('main')?.hidden &&
      document.getElementById('tabp-settings').hidden && frames.get(frame) === state;
  }
  async function check(frame, state, operation) {
    if (!active(frame,state)) fail('MOD_INACTIVE');
    let response;
    try { response = await fetch('/api/mods', {cache:'no-store'}); }
    catch { fail('WORKSPACE_UNAVAILABLE'); }
    if (!response.ok) fail('WORKSPACE_UNAVAILABLE');
    const catalog = await response.json();
    const node = catalog.find(node => node.id === state.id);
    if (!active(frame,state) || !node?.imported || !node.mounted || String(node.mountVersion) !== state.revision)
      fail('MOD_INACTIVE');
    if (node.hostApi?.version !== 1 || !node.hostApi.capabilities.includes(operation)) fail('NOT_DECLARED');
    return node;
  }
  function consent(title, detail) {
    return new Promise(resolve => {
      document.getElementById('mod-host-title').textContent = title;
      document.getElementById('mod-host-detail').textContent = detail;
      dialog.returnValue = '';
      const expiry = setTimeout(() => { if (dialog.open) dialog.close('deny'); }, 30000);
      dialog.addEventListener('close', () => {
        clearTimeout(expiry);
        resolve(dialog.returnValue === 'allow');
      }, {once:true});
      dialog.showModal();
    });
  }
  async function hostRead(host, path, binding) {
    let result;
    try { result = await host.request({method:'GET',path}, binding); }
    catch (error) { fail(error.message === 'hostContextChanged' ? 'PROJECT_CHANGED' : 'HOST_UNAVAILABLE'); }
    if (result?.status !== 200) fail('HOST_UNAVAILABLE');
    let data;
    try { data = typeof result.body === 'string' ? JSON.parse(result.body) : result.body; }
    catch { fail('HOST_UNAVAILABLE'); }
    return {data, tag:result.etag};
  }
  function revisionTag(revision) {
    const id = revision.data?.uuid, tag = revision.tag;
    if (typeof id !== 'string' || !id || typeof tag !== 'string' ||
        !/^"[^";\r\n]+;[0-9]+"$/.test(tag) || !tag.startsWith('"' + id + ';'))
      fail('HOST_UNAVAILABLE');
    return tag;
  }
  async function read(frame, state, node, host) {
    state.snapshot = null;
    if (!await consent('允许「' + node.name + '」读取选中的循环标记？',
      '只返回当前工程选中的循环标记名称，不会改动工程。')) fail('DENIED');
    await check(frame,state,'markers.read');
    const binding = await host.binding().catch(() => fail('HOST_UNAVAILABLE'));
    const tag = revisionTag(await hostRead(host,REVISION,binding));
    const tracks = (await hostRead(host,TRACKS,binding)).data;
    if (!Array.isArray(tracks) || tracks.some(track => !number(track?.id)) ||
        new Set(tracks.map(track => track.id)).size !== tracks.length) fail('HOST_UNAVAILABLE');
    if (tracks.length > 32) fail('SELECTION_LIMIT');
    const refs = new Map();
    for (const track of tracks) {
      if (!active(frame,state)) fail('MOD_INACTIVE');
      const prefix = TRACKS + '/' + track.id + '/cycle-markers';
      const response = await hostRead(host,prefix,binding);
      if (response.tag !== tag) fail('PROJECT_CHANGED');
      if (!Array.isArray(response.data)) fail('HOST_UNAVAILABLE');
      for (const marker of response.data) {
        if (marker?.selected !== true) continue;
        if (!number(marker.id) || typeof marker.description !== 'string' ||
            marker.description.length > 4096) fail('HOST_UNAVAILABLE');
        if (refs.size >= 64) fail('SELECTION_LIMIT');
        refs.set(uuid(), {path:prefix + '/' + marker.id, id:marker.id, description:marker.description});
      }
    }
    if (revisionTag(await hostRead(host,REVISION,binding)) !== tag) fail('PROJECT_CHANGED');
    await check(frame,state,'markers.read');
    state.snapshot = {tag, binding, refs, expires:Date.now()+120000};
    return {markers:[...refs].map(([ref, marker]) => ({ref, description:marker.description}))};
  }
  async function rename(frame, state, node, args, host) {
    const snapshot = state.snapshot;
    const item = snapshot?.refs.get(args?.ref);
    const name = args?.description;
    if (!item || Date.now() >= snapshot.expires) fail('READ_AGAIN');
    if (typeof name !== 'string' || !name.trim() || /[\u0000-\u001f\u007f]/.test(name) ||
        new TextEncoder().encode(name).length > 4096) fail('INVALID_NAME');
    if (!await consent('允许「' + node.name + '」改一个循环标记？',
      '从「' + item.description + '」改为「' + name + '」。只改名称。')) fail('DENIED');
    await check(frame,state,'markers.rename');
    if (Date.now() >= snapshot.expires) fail('READ_AGAIN');
    const current = await hostRead(host,item.path,snapshot.binding);
    const marker = Array.isArray(current.data) && current.data.length === 1 ? current.data[0] : null;
    if (current.tag !== snapshot.tag || marker?.id !== item.id || marker.selected !== true ||
        marker.description !== item.description) fail('PROJECT_CHANGED');
    await check(frame,state,'markers.rename');
    state.snapshot = null;
    if (name === item.description) return {changed:false};
    let result;
    try {
      result = await host.request({method:'PATCH',path:item.path,body:{description:name},ifMatch:current.tag},
        snapshot.binding);
    } catch { fail('WRITE_UNKNOWN'); } // A lost reply does not prove the write failed.
    if (result?.status === 412 || result?.status === 404) fail('PROJECT_CHANGED');
    if (!Number.isInteger(result?.status) || result.status < 200 || result.status >= 300) fail('WRITE_UNKNOWN');
    return {changed:true};
  }
  async function dispatch(frame, state, data) {
    if (data.operation !== 'markers.read' && data.operation !== 'markers.rename') fail('UNKNOWN_OPERATION');
    if (!window.venusPanelBridge || !window.VenusProject?.host) fail('OPEN_IN_NUENDO');
    const node = await check(frame,state,data.operation);
    return data.operation === 'markers.read' ? read(frame,state,node,window.VenusProject.host) :
      rename(frame,state,node,data.args,window.VenusProject.host);
  }
  window.addEventListener('message', async event => {
    const data = event.data;
    if (event.origin !== 'null' || data?.type !== 'venus:mod-host:v1:request' ||
        typeof data.id !== 'string' || data.id.length > 64) return;
    const frame = [...view.children].find(frame => frame.contentWindow === event.source);
    const state = frames.get(frame);
    if (!state || data.token !== state.token) return;
    const reply = payload => event.source?.postMessage({type:'venus:mod-host:v1:response',
      token:state.token,id:data.id,...payload},'*');
    if (busy) return reply({error:'BUSY'});
    busy = true;
    try { reply({result:await dispatch(frame,state,data)}); }
    catch (error) {
      const known = /^[A-Z][A-Z_]+$/.test(error?.message) ? error.message : 'HOST_UNAVAILABLE';
      reply({error:known});
    } finally { busy = false; }
  });
  window.WorkspaceModHost = Object.freeze({
    attach(frame, node) {
      const token = uuid();
      frames.set(frame,{token,id:node.id,revision:String(node.mountVersion),snapshot:null});
      frame.src += '#venus-host-v1=' + token;
    }
  });
})();
