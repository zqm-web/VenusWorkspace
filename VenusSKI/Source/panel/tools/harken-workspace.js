(() => {
  const TOOL = 'harken-receiver';
  const card = document.getElementById('harken-arrangement-card');
  const frame = document.getElementById('harken-frame');
  const notice = document.getElementById('harken-frame-status');
  const tab = document.getElementById('tabp-tools');
  if (!panelBridge) {
    notice.textContent = '在 Nuendo 面板中打开此工具，可以编排导入。';
    return;
  }
  let origin = null, ready = false, timer, polling = false, restartsSeen = null, recoveredAt = 0;
  let switchProblem = null, revision = 0;
  const visible = () => !document.hidden && card.classList.contains('on') && tab.classList.contains('on');
  const service = command => callIPC('Local Tool', {action:'service', toolId:TOOL, command});
  const reasons = {
    localToolProtocolMismatch:'接收程序与面板版本不一致，请重新安装接收程序。',
    invalidLocalToolManifest:'接收程序的安装记录无效，请重新安装。',
    localToolStartFailed:'接收程序的可执行文件无法启动，请重新安装。',
    localToolRequestUnknown:'接收程序启动后没有应答。',
    invalidLocalToolRequest:'当前安装的 VenusSKI 还不支持关闭接收程序，更新 VenusSKI 后可用。',
    localToolSettingNotSaved:'无法保存接收程序设置。',
    localToolSettingUnavailable:'无法读取接收程序设置。'
  };
  // Asked for from the arrangement page. The page disappears with the receiver, so the way back is offered here.
  async function switchReceiver(command) {
    const status = await service(command).catch(() => null);
    ++revision;
    if (status?.success) {
      switchProblem = null;
      if (command === 'stop') detach();
    } else {
      const action = command === 'stop' ? '关闭' : '开启';
      switchProblem = {at:Date.now(), text:'接收程序没有' + action + '：' + (reasons[status?.error] || '插件没有应答，请再试一次。')};
    }
    tick();
  }
  function show(message, action, run) {
    const label = document.createElement('span');
    label.textContent = message;
    notice.replaceChildren(label);
    notice.style.cssText = 'flex:0 0 auto;display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding-top:10px;padding-bottom:10px';
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tv-btn';
      button.textContent = action;
      button.onclick = async () => { button.disabled = true; await run(); tick(); };
      notice.append(button);
    }
    notice.hidden = false;
  }
  function tell() {
    if (ready && origin) frame.contentWindow.postMessage({type:'harken-tool-visible', visible:visible()}, origin);
  }
  function detach() {
    ready = false; origin = null; frame.hidden = true;
    if (frame.getAttribute('src')) frame.removeAttribute('src');
  }
  async function tick() {
    clearTimeout(timer);
    if (polling) return;
    if (!visible()) { tell(); return; }
    polling = true;
    const reading = revision;
    const status = await service('status').catch(() => null);
    polling = false;
    if (!visible()) { tell(); return; }
    if (revision !== reading) { tick(); return; }
    if (!status || status.success === false) {
      if (!ready) show('暂时读不到接收程序的状态，正在重试…');
    } else if (status.state === 'ready') {
      const target = 'http://127.0.0.1:' + status.port;
      if (restartsSeen != null && status.restarts > restartsSeen) recoveredAt = Date.now();
      restartsSeen = status.restarts;
      if (origin !== target) {
        detach(); origin = target; frame.src = origin + '/ui';
        show('正在打开编排页面…');
      } else if (ready) {
        frame.hidden = false;
        if (switchProblem && Date.now() - switchProblem.at < 15000) show(switchProblem.text);
        else if (status.updateAvailable) show('编排页面有更新。刷新约需几秒，已保存的编排和交付记录不受影响；正在导出时请等这一轮结束再刷新。', '刷新为新版', () => service('restart'));
        else if (Date.now() - recoveredAt < 60000) show('接收程序刚才意外退出，已自动恢复。如果期间正好在导出，请核对本轮结果是否齐全。');
        else notice.hidden = true;
        tell();
      }
    } else {
      detach();
      if (status.state === 'starting') show('正在启动接收程序…');
      else if (status.state === 'stopping') show('正在关闭接收程序，等待已收到的任务结束…');
      else if (status.state === 'stopped') show(switchProblem && Date.now() - switchProblem.at < 15000 ? switchProblem.text :
        '接收程序已关闭。关闭期间 Nuendo 导出的文件不会写入 Harken；重启 Nuendo 后也保持关闭，直到在这里重新开启。',
        '开启接收程序', () => switchReceiver('start'));
      else if (status.state === 'notInstalled') show('这台电脑还没有安装 Harken 接收程序。请运行接收程序安装包中的 install.ps1，安装完成后这里会自动连接。');
      else show('接收程序已停止' + (status.error ? '（' + (reasons[status.error] || '退出代码 ' + status.error.replace(/\D/g, '')) + '）' : '') + '。',
        '启动接收程序', () => switchReceiver('start'));
      restartsSeen = status.restarts;
    }
    timer = setTimeout(tick, ready ? 3000 : 1000);
  }
  window.addEventListener('message', event => {
    if (!origin || event.origin !== origin || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'harken-tool-stop') { switchReceiver('stop'); return; }
    if (event.data?.type !== 'harken-tool-ready') return;
    ready = true;
    notice.hidden = true;
    frame.hidden = false;
    tell();
  });
  const observe = new MutationObserver(tick);
  [card, tab].forEach(node => observe.observe(node, {attributes:true, attributeFilter:['class']}));
  document.addEventListener('visibilitychange', tick);
  tick();
})();
