'use strict';
const tool = document.body.dataset.tool;
const windowId = parent.workspaceEngineWindowId ||= crypto.randomUUID();
const status = document.querySelector('[role="status"]');
const retry = document.querySelector('button');
let child, pending = false, origin, version, checking = false, reconnect = false, revision = 0;
let visible = !window.frameElement?.hidden;
function syncVisibility() {
  if (!origin || !child) return;
  child.contentWindow.postMessage({type:'workspace-tool-visibility', visible}, origin);
  if (!visible && tool === 'xy-performance') {
    child.contentWindow.postMessage({type:'xy-deactivate'}, origin);
  }
}
async function route(action) {
  const reply = await fetch('/api/engine-tools/' + tool + '/' + action, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({windowId})
  });
  if (!reply.ok) throw new Error('工具未安装或连接已关闭。');
  const result = await reply.json();
  if (result.error) throw new Error(result.error);
  return result;
}
async function checkUpdate() {
  if (pending || checking || !visible || document.hidden) return;
  if (reconnect) return openTool();
  if (!child || !version) return;
  checking = true;
  const current = version;
  try {
    const info = await route('check');
    if (current === version && info.version !== current && visible && !document.hidden) await openTool();
  } catch { /* An explicit refresh reports connection errors. */ }
  finally { checking = false; }
}
async function openTool() {
  if (pending) return;
  pending = true;
  retry.hidden = true;
  status.hidden = false;
  status.textContent = '正在连接…';
  try {
    const result = await route('open');
    const url = new URL(result.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('工具地址无效。');
    origin = url.origin;
    if (!child) {
      child = document.createElement('iframe');
      child.dataset.tool = tool;
      child.title = window.frameElement?.title || tool;
      child.referrerPolicy = 'no-referrer';
      child.addEventListener('load', syncVisibility);
      document.body.append(child);
    }
    version = result.version;
    reconnect = false;
    url.searchParams.set('r', String(++revision));
    child.src = url.href;
    status.hidden = true;
  } catch (error) {
    status.textContent = error.message;
    retry.hidden = false;
  } finally {
    pending = false;
  }
}
retry.onclick = openTool;
window.addEventListener('message', event => {
  if (event.source === parent && event.origin === location.origin) {
    if (event.data?.type === 'workspace-refresh') openTool();
    else if (['workspace-hidden', 'workspace-visible'].includes(event.data?.type)) {
      visible = event.data.type === 'workspace-visible';
      syncVisibility();
      if (visible) checkUpdate();
    }
  }
  if (event.source === child?.contentWindow && event.origin === origin &&
      event.data?.type === 'workspace-engine-reconnect') {
    reconnect = true;
    if (visible) openTool();
  }
});
window.addEventListener('focus', checkUpdate);
document.addEventListener('visibilitychange', checkUpdate);
openTool();
