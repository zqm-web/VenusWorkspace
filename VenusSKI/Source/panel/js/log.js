// ── Log ───────────────────────────────────────────────────────────────────────
function addLog(cap, result) {
  logs.unshift({ t: now(), cap, result });
  if (logs.length > 200) logs.pop();
  renderSidebarLog();
}

// ── Log sidebar ───────────────────────────────────────────────────────────────
let logOpen = false;
const LOG_SIDEBAR_W = 310;

function toggleLogPanel() {
  logOpen = !logOpen;
  const sb = document.getElementById('log-sidebar');
  const btn = document.getElementById('hd-log');
  if (logOpen) {
    sb.classList.add('open');
    btn.classList.add('active');
    renderSidebarLog();
    postResize(LOG_SIDEBAR_W);
  } else {
    sb.classList.remove('open');
    btn.classList.remove('active');
    postResize(-LOG_SIDEBAR_W);
  }
}

function postResize(delta) {
  panelBridge?.postMessage(JSON.stringify({ type: 'resize', delta }));
}

function renderSidebarLog() {
  const el = document.getElementById('sb-list');
  if (!el) return;
  if (logs.length === 0) {
    el.innerHTML = '<div class="sb-empty">暂无执行记录</div>';
    return;
  }
  el.innerHTML = logs.slice(0, 100).map((l, i) => {
    const r = l.result != null ? String(l.result) : '';
    const isErr = r.includes('"success":false') || r.includes('"error"') || r.includes('ipc_timeout');
    const preview = r.length > 220 ? r.slice(0, 220) + '…' : r;
    return `<div class="sb-entry" onclick="showSbDetail(${i})">
      <div class="sb-entry-hd">
        <span class="sb-entry-t">${l.t}</span>
        <span class="sb-entry-cap">${escHtml(l.cap)}</span>
        <span class="sb-copy" onclick="event.stopPropagation();copySbEntry(${i})">复制</span>
      </div>
      <div class="sb-entry-res${isErr?' err':''}">${escHtml(preview)}</div>
    </div>`;
  }).join('');
}

function showSidebarText(text) {
  const detail = document.getElementById('sb-detail');
  const input = document.getElementById('sb-detail-ta');
  input.value = text;
  detail.style.display = 'block';
  input.select();
}

function entryText(entry) {
  return `[${entry.t}] ${entry.cap}\n${entry.result}`;
}

function showSbDetail(i) {
  if (logs[i]) showSidebarText(entryText(logs[i]));
}

async function copySbEntry(i) {
  const entry = logs[i];
  if (!entry) return;
  const text = entryText(entry);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The detail view also supports manual copy when clipboard access is unavailable.
  }
  showSidebarText(text);
}

async function copyAllLogs(button) {
  if (!logs.length) { alert('日志为空'); return; }
  const text = logs.map(entryText).join('\n\n---\n\n');
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = '已复制!';
    setTimeout(() => { button.textContent = '复制全部'; }, 1500);
  } catch {
    showSidebarText(text);
  }
}

function clearLog() {
  logs.length = 0;
  document.getElementById('sb-detail-ta').value = '';
  document.getElementById('sb-detail').style.display = 'none';
  renderSidebarLog();
}
