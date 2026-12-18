'use strict';
document.addEventListener('workspace:settings', event => {
  if (event.detail === 'api' || event.detail === 'sys') openSettingsPanel();
});
window.switchTab = () => document.getElementById('close-settings').click();
window.addEventListener('venus-settings-ready', openSettingsPanel);
if (panelBridge) {
  window.reloadNuendoCmds = async () => {
    const input = document.getElementById('sp-xmlpath');
    panelSettings.setItem('venus_xmlpath', input.value.trim());
    const tab = document.querySelector('#workspace-tabs [data-id="nuendo-commands"]');
    if (tab) {
      const existing = document.querySelector('#workspace-view iframe[data-id="nuendo-commands"]');
      tab.click();
      if (existing?.contentWindow.loadNuendoCmds) existing.contentWindow.loadNuendoCmds();
    } else {
      const result = await callIPC('List Commands', input.value.trim() ? {xmlPath:input.value.trim()} : {}, 30000);
      const count = Object.values(result?.categories || {}).reduce((sum, entries) => sum + entries.length, 0);
      alert(result?.success ? '已加载 ' + count + ' 条 Nuendo 指令。' : '加载失败：' + (result?.error || '未收到应答'));
    }
  };
}
for (const action of ['testConn()', 'reloadNuendoCmds()']) {
  const control = document.querySelector('.legacy-settings [onclick="' + action + '"]');
  if (control && !panelBridge) {
    control.removeAttribute('onclick');
    control.setAttribute('aria-disabled','true');
    control.title = '此操作需要 Nuendo 宿主连接';
    control.style.opacity = '.5';
  }
}
