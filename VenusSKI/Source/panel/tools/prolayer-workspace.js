(() => {
  if (!window.chrome?.webview || location.protocol !== 'file:') return;
  const shell = document.getElementById('workbench-connector');
  const engineCard = document.getElementById('harken-engine-card');
  const designCard = document.getElementById('sound-design-card');
  const xyCard = document.getElementById('xy-performance-card');
  const toolsTab = document.getElementById('tabp-tools');
  const randomCard = document.getElementById('random-container-card');
  const tabNav = document.querySelector('.tab-nav');
  const frame = shell.querySelector('iframe');
  frame.title = 'Harken 工作台';

  const workspace = document.createElement('div');
  workspace.id = 'ski-engine-workspace';
  workspace.hidden = true;
  shell.replaceWith(workspace);

  const status = shell.querySelector('#prolayer-status');
  workspace.append(status, frame);

  // Place the workbench refresh trigger quietly in the existing top tab strip
  // instead of creating a full-width bar above the tool stage or calling location.reload().
  const refresh = document.createElement('button');
  refresh.className = 'tab-wb-refresh';
  refresh.type = 'button';
  refresh.hidden = true;
  refresh.title = '重新加载当前 Harken 工作台并同步最新前后端代码（不影响其他页签）';
  refresh.textContent = '↻ 刷新工作台';
  if (tabNav) tabNav.append(refresh);

  engineCard.replaceChildren();
  designCard.replaceChildren();
  randomCard?.replaceChildren();
  xyCard?.replaceChildren();

  const retry = status.querySelector('button');
  const tools = [engineCard, designCard, randomCard, xyCard].filter(Boolean);
  const validPort = port => Number.isInteger(port) && port > 0 && port < 65536;

  let origin = '';
  let loadedVersion = '';
  let reloadSeq = 0;
  let lastCheckAt = 0;
  let checking = false;
  let phase = 'idle';
  let timeout;

  function activeWorkbenchTool() {
    if (!toolsTab.classList.contains('on')) return null;
    return tools.find(tool => tool.classList.contains('on')) || null;
  }

  function show(next, message) {
    phase = next;
    status.hidden = next === 'ready';
    status.querySelector('span').textContent = message;
    retry.hidden = next !== 'failed';
    refresh.disabled = next === 'opening';
  }

  async function callConnector(request) {
    let result = await callIPC('Local Tool', {toolId: 'prolayer', request});
    while (result?.localPending || result?.starting) {
      if (result.starting) {
        show('opening', '正在等待工作台完成更新…');
        await new Promise(resolve => setTimeout(resolve, 180));
        result = await callIPC('Local Tool', {toolId: 'prolayer', request});
      } else {
        await new Promise(resolve => setTimeout(resolve, 60));
        result = await callIPC('Local Tool', {action: 'poll', localTicket: result.localTicket});
      }
    }
    return result;
  }

  async function open(forceReload = false) {
    if (phase === 'opening') return;
    clearTimeout(timeout);
    if (forceReload && phase === 'ready' && origin) {
      try { frame.contentWindow.postMessage({hideTools: true}, origin); } catch {}
    }
    show('opening', forceReload ? '正在刷新 Harken 工作台…' : '正在连接 Harken 工作台…');
    try {
      const result = await callConnector({action: 'open'});
      if (!result?.success || !validPort(result.port) || !/^[A-Za-z0-9_-]{43}$/.test(result.ticket || '')) {
        throw Error(result?.error === 'localToolNotInstalled' ? '本机尚未安装工作台连接工具。' : '未能连接 Harken 工作台。');
      }
      origin = 'http://127.0.0.1:' + result.port;
      loadedVersion = result.version || '';
      lastCheckAt = Date.now();
      const targetUrl = origin + '/ski/workspace.html?v=' + encodeURIComponent(loadedVersion.slice(0, 12))
        + '&r=' + (++reloadSeq) + '#' + result.ticket;
      frame.src = targetUrl;
      timeout = setTimeout(() => show('failed', '工作台未能打开。'), 10000);
    } catch (err) {
      show('failed', err.message);
    }
  }

  async function checkForUpdate() {
    if (checking || phase !== 'ready' || !activeWorkbenchTool() || document.hidden) return;
    if (Date.now() - lastCheckAt < 1200) return;
    checking = true;
    lastCheckAt = Date.now();
    try {
      const info = await callConnector({action: 'check'});
      if (info?.success && info.version && loadedVersion && info.version !== loadedVersion) {
        await open(true);
      }
    } catch {
      // Silent background check; explicit interaction will surface errors if truly broken.
    } finally {
      checking = false;
    }
  }

  refresh.onclick = () => open(true);
  retry.onclick = () => open(false);

  window.addEventListener('message', event => {
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    if (event.data === 'venus-prolayer-ready') {
      clearTimeout(timeout);
      show('ready', '');
      onSelect();
    } else if (event.data === 'venus-workbench-updating' || event.data === 'venus-workbench-refresh') {
      open(true);
    } else if (event.data === 'venus-prolayer-disconnected') {
      clearTimeout(timeout);
      show('failed', '工作台连接已断开。');
    }
  });

  function onSelect() {
    const selected = activeWorkbenchTool();
    const visible = Boolean(selected);
    workspace.hidden = !visible;
    refresh.hidden = !visible;
    if (!visible) {
      if (phase === 'ready' && origin) frame.contentWindow.postMessage({hideTools: true}, origin);
      return;
    }
    if (phase === 'idle') {
      open(false);
      return;
    }
    if (phase === 'ready') {
      frame.contentWindow.postMessage({showTool: selected.dataset.tool}, origin);
      checkForUpdate();
    }
  }

  window.addEventListener('focus', checkForUpdate);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });

  const observer = new MutationObserver(onSelect);
  for (const tool of [...tools, toolsTab]) observer.observe(tool, {attributes: true, attributeFilter: ['class']});
  onSelect();
})();
