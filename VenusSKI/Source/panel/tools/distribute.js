// ── Event Distribution Tool ───────────────────────────────────────────────────

const _distCurves = {
  'linear':      t => t,
  'ease-in':     t => t * t,
  'ease-out':    t => t * (2 - t),
  'ease-in-out': t => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t,
  'ease-in3':    t => t * t * t,
  'ease-out3':   t => { const u = t - 1; return u * u * u + 1; },
};

async function distributeEvents() {
  const execBtn  = document.getElementById('tc2-dist-exec');
  const statusEl = document.getElementById('tc2-dist-status');
  const setStatus = (msg, cls = '') => {
    if (statusEl) { statusEl.textContent = msg; statusEl.className = 'tc2-status' + (cls ? ' ' + cls : ''); }
  };
  const setDisabled = on => { if (execBtn) execBtn.disabled = on; };

  setDisabled(true);
  setStatus('读取工程状态…');

  // 1. Snapshot
  const snap = await callIPC('Project Snapshot', {}, 10000);
  if (!snap || !snap.success) { setStatus(snap?.error || '获取工程状态失败', 'err'); setDisabled(false); return; }

  // 2. Collect selected events (optional keyword filter)
  const kwRaw = (document.getElementById('tc2-dist-kw')?.value || '').trim();
  const kws   = kwRaw.split(',').map(k => k.trim().toLowerCase()).filter(Boolean);

  const events = [];
  for (const track of (snap.tracks || [])) {
    for (const ev of (track.events || [])) {
      if (!ev.selected || !ev.clipPtr) continue;
      if (kws.length === 0 || kws.some(kw => (ev.name || '').toLowerCase().includes(kw)))
        events.push({ clipPtr: ev.clipPtr, name: ev.name, position: ev.position });
    }
  }

  if (events.length < 3) {
    setStatus(events.length < 2 ? '需要至少 2 个选中事件' : '只有 2 个事件，首尾已是锚点，无中间事件可移动', 'err');
    setDisabled(false); return;
  }

  // 3. Sort by current position; first & last are anchors
  events.sort((a, b) => a.position - b.position);
  const rangeStart = events[0].position;
  const rangeEnd   = events[events.length - 1].position;
  const rangeLen   = rangeEnd - rangeStart;

  if (rangeLen <= 0) { setStatus('所有事件位置相同', 'err'); setDisabled(false); return; }

  // 4. Easing curve
  const curveName = document.querySelector('input[name="tc2-dist-curve"]:checked')?.value || 'ease-in';
  const curve     = _distCurves[curveName] || _distCurves['linear'];
  const N         = events.length;

  // 5. Calculate targets (first and last stay put)
  const targets = events.map((_, i) => rangeStart + curve(i / (N - 1)) * rangeLen);

  // 6. Move middle events
  const middleCount = N - 2;
  for (let i = 1; i < N - 1; i++) {
    const ev        = events[i];
    const targetPos = targets[i];
    setStatus(`移动 ${i}/${middleCount}: ${ev.name}…`);

    // Fresh snapshot for current track/event indices
    const snapFresh = await callIPC('Project Snapshot', {}, 10000);
    if (!snapFresh || !snapFresh.success) { setStatus('刷新快照失败', 'err'); setDisabled(false); return; }

    let found = null;
    for (const track of (snapFresh.tracks || [])) {
      for (const evt of (track.events || [])) {
        if (evt.clipPtr === ev.clipPtr) { found = { ti: track.index, ei: evt.index }; break; }
      }
      if (found) break;
    }
    if (!found) { setStatus(`未找到事件 ${ev.name}`, 'err'); setDisabled(false); return; }

    // Set cursor → select event (no seek) → Move to Cursor
    await callIPC('Set Cursor Position', { position: targetPos }, 3000);
    await callIPC('Select And Seek Event',
      { track_index: found.ti, event_index: found.ei, mode: 'single', seek: false }, 5000);
    await callIPC('Execute Command', { category: 'Edit', command: 'Move to Cursor' }, 5000);
  }

  const msg = `✓ 完成：${N} 个事件 ${curveName} 分布 · Ctrl+Z 可撤销`;
  setStatus(msg, 'ok');
  setDisabled(false);
  addLog('缓动分布', msg);
  if (typeof refreshProjectPanel === 'function') refreshProjectPanel();
}

// ── Curve picker and spacing preview ──────────────────────────────────────────
// Thumbnails and the preview are drawn from _distCurves, the same functions the
// tool uses to compute positions, so the picture cannot drift from the result.
(function initDistributeUI() {
  const picker = document.getElementById('tc2-dist-curves');
  const preview = document.getElementById('tc2-dist-preview');
  if (!picker || !preview) return;
  const labels = {
    'linear':      ['匀速', 'Linear'],
    'ease-in':     ['递进加速', 'Ease In'],
    'ease-out':    ['递进减速', 'Ease Out'],
    'ease-in-out': ['S 形', 'Ease In-Out'],
    'ease-in3':    ['指数加速', 'Ease In³'],
    'ease-out3':   ['指数减速', 'Ease Out³'],
  };
  const PREVIEW_COUNT = 7, DEFAULT_CURVE = 'ease-in';
  const thumb = curve => {
    let d = '';
    for (let i = 0; i <= 24; ++i) d += (i ? 'L' : 'M') + (4 + i / 24 * 56).toFixed(1) + ' ' + (36 - curve(i / 24) * 32).toFixed(1);
    return '<svg viewBox="0 0 64 40" aria-hidden="true"><path d="M4 36H60" class="axis"/><path d="' + d + '"/></svg>';
  };
  picker.innerHTML = Object.keys(_distCurves).map(name => {
    const [title, sub] = labels[name] || [name, ''];
    return '<label class="tv-curve" data-curve="' + name + '"><input type="radio" name="tc2-dist-curve" value="' + name + '"'
      + (name === DEFAULT_CURVE ? ' checked' : '') + '>' + thumb(_distCurves[name]) + '<b>' + title + '</b><small>' + sub + '</small></label>';
  }).join('');
  let dots = '';
  for (let i = 0; i < PREVIEW_COUNT; ++i) dots += '<i class="tv-dist-dot' + (i === 0 || i === PREVIEW_COUNT - 1 ? ' anchor' : '') + '"></i>';
  preview.innerHTML = dots;
  function drawPreview() {
    const name = picker.querySelector('input:checked')?.value || DEFAULT_CURVE;
    const curve = _distCurves[name] || _distCurves.linear;
    preview.querySelectorAll('.tv-dist-dot').forEach((dot, i) => { dot.style.left = (curve(i / (PREVIEW_COUNT - 1)) * 100).toFixed(2) + '%'; });
  }
  picker.addEventListener('change', drawPreview);
  drawPreview();
})();
