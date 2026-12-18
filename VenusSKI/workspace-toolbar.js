'use strict';
(() => {
  const toolbar = document.getElementById('workspace-toolbar');
  if (!toolbar) return;
  const sidebarIds = {'execution-log': 'log-sidebar', 'project-status': 'proj-sidebar'};
  const controls = new Map();
  if (panelBridge) {
    const bar = toolbar.closest('.titlebar');
    initTitlebarDrag(bar);
    const overlay = document.createElement('div');
    overlay.id = 'resize-top-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;height:6px;z-index:9999;cursor:n-resize';
    document.body.prepend(overlay);
    initTopResizeOverlay(overlay);
    for (const [style, title, symbol, action] of [
      ['tb-min', '最小化', '−', wndMinimize], ['tb-close', '关闭', '✕', wndClose]
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tb-btn ' + style;
      button.title = title;
      button.setAttribute('aria-label', title);
      button.textContent = symbol;
      button.onclick = action;
      bar.append(button);
    }
    window.addEventListener('venus-settings-ready', () => restoreTopmost(controls.get('pin')));
  }

  function attachSidebar(id) {
    const sidebar = sidebarIds[id];
    const template = document.getElementById('template-' + sidebar);
    document.body.append(template.content.cloneNode(true));
    if (id !== 'project-status' || panelBridge) return;
    const panel = document.getElementById(sidebar);
    const search = panel.querySelector('#proj-search');
    search.disabled = true;
    search.title = '搜索轨道和事件需要连接 Nuendo';
    const refresh = panel.querySelector('[onclick="refreshProjectPanel()"]');
    refresh.removeAttribute('onclick');
    refresh.addEventListener('click', showOffline);
    const close = panel.querySelector('[onclick="toggleProjPanel()"]');
    close.removeAttribute('onclick');
    close.addEventListener('click', () => toggleProject(false));
    showOffline();
  }

  function showOffline() {
    const empty = document.createElement('div');
    empty.className = 'proj-empty';
    empty.textContent = '浏览器预览未连接 Nuendo，工程状态请在 Nuendo 面板中查看。';
    document.getElementById('proj-body').replaceChildren(empty);
  }

  function toggleProject(open) {
    document.getElementById('proj-sidebar').classList.toggle('open', open);
    const control = controls.get('project-status');
    control.classList.toggle('active', open);
    control.setAttribute('aria-expanded', String(open));
  }

  function create(node) {
    if (node.id === 'connection-status') {
      const status = document.createElement('span');
      status.className = 'hd-status';
      status.setAttribute('role', 'status');
      const dot = document.createElement('i');
      dot.className = 'hd-dot';
      if (!panelBridge) dot.style.cssText = 'background:#888;box-shadow:none';
      const label = document.createElement('span');
      label.textContent = panelBridge ? '已连接' : '浏览器预览 · Nuendo 未连接';
      status.append(dot, label);
      return status;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tb-btn';
    button.title = node.title;
    button.setAttribute('aria-label', node.name);
    button.textContent = node.symbol;
    if (node.id === 'pin') {
      button.id = 'tb-pin';
      if (panelBridge) {
        button.onclick = toggleTopmost;
        restoreTopmost(button);
      } else {
        button.disabled = true;
        button.title = '固定置顶仅在 Nuendo 面板中可用';
      }
    } else {
      attachSidebar(node.id);
      button.setAttribute('aria-controls', sidebarIds[node.id]);
      if (node.id === 'execution-log') {
        button.id = 'hd-log';
        button.onclick = toggleLogPanel;
      } else {
        button.id = 'hd-proj';
        button.setAttribute('aria-expanded', 'false');
        button.onclick = panelBridge ? toggleProjPanel : () => toggleProject(!button.classList.contains('active'));
      }
    }
    return button;
  }

  document.addEventListener('venus:execution-log', event => {
    if (controls.has('execution-log')) addLog(event.detail.cap, event.detail.result);
  });
  document.addEventListener('workspace:toolbar', event => {
    const nodes = event.detail.filter(node =>
      ['connection-status', 'pin', 'execution-log', 'project-status'].includes(node.id));
    const installed = new Map(nodes.map(node => [node.id, String(node.mountVersion)]));
    for (const [id, control] of controls) {
      if (installed.get(id) === control.dataset.mountVersion) continue;
      if (id === 'execution-log' && logOpen) toggleLogPanel();
      if (id === 'project-status' && projOpen) toggleProjPanel();
      if (id === 'pin' && panelBridge && topmostOn) toggleTopmost();
      if (sidebarIds[id]) document.getElementById(sidebarIds[id])?.remove();
      control.remove();
      controls.delete(id);
    }
    for (const node of nodes) {
      if (!controls.has(node.id)) {
        const control = create(node);
        control.dataset.id = node.id;
        control.dataset.mountVersion = String(node.mountVersion);
        controls.set(node.id, control);
      }
      toolbar.append(controls.get(node.id));
    }
  });
})();
