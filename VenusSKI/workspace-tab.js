'use strict';
// Each tab keeps its own view state; the execution log belongs to the window.
function addLog(cap, result) {
  if (parent !== window && parent.location.origin === location.origin) {
    parent.document.dispatchEvent(new CustomEvent('venus:execution-log', {detail: {cap, result}}));
  }
}

const toolStage = document.getElementById('tabp-tools');
if (toolStage && window.frameElement) {
  if (panelBridge && parent.VenusProject && typeof refreshProjectPanel !== 'function') {
    window.refreshProjectPanel = () => parent.refreshProjectPanel();
  }
  const sync = () => toolStage.classList.toggle('on', !window.frameElement.hidden);
  window.addEventListener('message', event => {
    if (event.source === parent && event.origin === location.origin &&
        ['workspace-hidden', 'workspace-visible'].includes(event.data?.type)) sync();
  });
  sync();
}

switch (document.body.dataset.workspacePage) {
  case 'agent': {
    document.getElementById('init-time').textContent = now();
    const select = document.getElementById('api-provider');
    function syncProvider() {
      select.value = getCurrentProvider().id;
      const key = document.getElementById('api-key');
      const provider = getCurrentProvider();
      key.value = agentKey(provider.id) || '';
      key.placeholder = provider.keyHint || 'API Key...';
      updateApiStatus();
      updateAgentDisclosure();
    }
    syncProvider();
    keyOwner.addEventListener('venus-session-key', syncProvider);
    window.addEventListener('pagehide', () => keyOwner.removeEventListener('venus-session-key', syncProvider));
    window.addEventListener('storage', syncProvider);
    window.addEventListener('venus-settings-ready', syncProvider);
    window.addEventListener('venus-setting-changed', syncProvider);
    break;
  }
  case 'venus':
    setMode('venus');
    selCapByName('Transport Info');
    break;
  case 'nuendo-commands':
    if (panelBridge) {
      const run = document.querySelector('.qe-btn');
      run.title = '请先选择 Nuendo 指令';
      document.getElementById('qe-result').textContent = '选择指令后点击执行...';
      const select = window.selNuendoCmd;
      window.selNuendoCmd = (category, command) => {
        select(category, command);
        run.removeAttribute('aria-disabled');
        run.style.opacity = '';
        run.title = '执行所选 Nuendo 指令';
        run.onclick = runQE;
      };
    }
    setMode('nuendo');
    break;
}
