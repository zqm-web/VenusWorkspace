(() => {
  const card = document.getElementById('studio-web-card');
  const tab = document.getElementById('tabp-tools');
  const frame = card.querySelector('iframe');
  const status = document.getElementById('studio-web-status');
  let timer, pending = false;
  const service = command => callIPC('Local Tool', {action:'service', toolId:'harken-receiver', command});
  const visible = () => !document.hidden && card.classList.contains('on') && tab.classList.contains('on');
  function message(text, label, action) {
    status.hidden = false;
    status.replaceChildren(document.createTextNode(text + ' '));
    if (label) {
      const button = document.createElement('button');
      button.className = 'tv-btn'; button.textContent = label;
      button.onclick = async () => {button.disabled = true; try {
        const result = await service(action);
        if (result?.success && action === 'restart') {
          frame.hidden = true;
          frame.removeAttribute('src');
        }
      } finally {tick()}};
      status.append(button);
    }
  }
  async function tick() {
    clearTimeout(timer);
    if (!visible() || pending) return;
    pending = true;
    try {
      const state = await service('status');
      if (state?.state === 'ready' && state.updateAvailable) {
        message('接收程序有更新。', '刷新为新版', 'restart');
      } else if (state?.state === 'ready') {
        const url = 'http://127.0.0.1:' + state.port + '/studio/';
        if (frame.getAttribute('src') !== url) frame.src = url;
        frame.hidden = false; status.hidden = true;
      } else if (state?.state === 'stopped') {
        frame.hidden = true; message('接收程序已关闭。', '开启接收程序', 'start');
      } else {
        frame.hidden = true; message('正在连接工程编辑器…');
      }
    } catch { message('暂时无法连接工程编辑器。'); }
    finally {pending = false; if (visible()) timer = setTimeout(tick, 2500);}
  }
  const observer = new MutationObserver(tick);
  for (const n of [tab, card]) observer.observe(n,{attributes:true,attributeFilter:['class']});
  document.addEventListener('visibilitychange',tick);
  tick();
})();
