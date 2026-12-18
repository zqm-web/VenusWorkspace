// ── Sound Effect Alignment Tool ───────────────────────────────────────────────
async function alignSoundEffects() {
  const execBtn  = document.getElementById('tc2-align-exec');
  const statusEl = document.getElementById('tc2-align-status');
  const curEl    = document.getElementById('tc2-cursor');
  const setStatus = (msg, cls = '') => {
    if (statusEl) { statusEl.textContent = msg; statusEl.className = 'tc2-status' + (cls ? ' ' + cls : ''); }
  };
  const setDisabled = on => { if (execBtn) execBtn.disabled = on; };

  setDisabled(true);
  setStatus('正在读取工程状态…');

  // 1. Project snapshot
  const snap = await VenusProject.refresh().catch(error => ({success:false, error:error.message}));
  if (!snap || !snap.success) { setStatus(snap?.error || '获取工程状态失败', 'err'); setDisabled(false); return; }
  const sr = snap.sampleRate || 48000;

  // 2. Cursor position
  const ps = await callIPC('Get Play State', {}, 5000);
  if (!ps || !ps.success) { setStatus('获取光标位置失败', 'err'); setDisabled(false); return; }
  const cursor = ps.position;
  if (curEl) curEl.setAttribute('data-time', fmtPos(cursor));

  // 3. Keywords
  const chargeKws = (document.getElementById('tc2-charge-kw')?.value || '')
    .split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
  const hitKws = (document.getElementById('tc2-hit-kw')?.value || '')
    .split(',').map(k => k.trim().toLowerCase()).filter(Boolean);

  // 4. Find selected events — store clipPtr as stable identifier, not indices
  const toMove = [];
  for (const track of (snap.tracks || [])) {
    for (const ev of (track.events || [])) {
      if (!ev.selected || !ev.clipPtr) continue;
      const name = (ev.name || '').toLowerCase();
      if (chargeKws.some(kw => name.includes(kw)))
        toMove.push({ clipPtr: ev.clipPtr, name: ev.name, isCharge: true, lenSec: ev.length / sr });
      else if (hitKws.some(kw => name.includes(kw)))
        toMove.push({ clipPtr: ev.clipPtr, name: ev.name, isCharge: false });
    }
  }
  _updateAlignDiagram(toMove.filter(e => e.isCharge), toMove.filter(e => !e.isCharge));

  if (toMove.length === 0) {
    setStatus('未找到匹配的选中事件（检查关键词和选中状态）', 'err');
    setDisabled(false); return;
  }

  // 5. Move each event — refresh snapshot before each move to get current indices
  for (let i = 0; i < toMove.length; i++) {
    const ev = toMove[i];
    const label = ev.isCharge ? '蓄力' : '命中';
    setStatus(`移动${label} ${i+1}/${toMove.length}: ${ev.name}…`);

    // Fresh snapshot to get up-to-date track/event indices
    const snapFresh = await callIPC('Project Snapshot', {}, 10000);
    if (!snapFresh || !snapFresh.success) {
      setStatus(`刷新快照失败 (${ev.name})`, 'err'); setDisabled(false); return;
    }

    // Locate event by clipPtr in fresh snapshot
    let found = null;
    for (const track of (snapFresh.tracks || [])) {
      for (const evt of (track.events || [])) {
        if (evt.clipPtr === ev.clipPtr) { found = { ti: track.index, ei: evt.index }; break; }
      }
      if (found) break;
    }
    if (!found) { setStatus(`未找到事件 ${ev.name}`, 'err'); setDisabled(false); return; }

    await _toolMoveEvent(found.ti, found.ei, ev.isCharge);
  }

  const chargeCount = toMove.filter(e => e.isCharge).length;
  const hitCount    = toMove.filter(e => !e.isCharge).length;
  const msg = `✓ 完成：${chargeCount} 蓄力 + ${hitCount} 命中 · Ctrl+Z 可撤销`;
  setStatus(msg, 'ok');
  setDisabled(false);
  addLog('音效对齐', msg);
  refreshProjectPanel();
}

async function _toolMoveEvent(trackIndex, eventIndex, isCharge) {
  await callIPC('Select And Seek Event',
    { track_index: trackIndex, event_index: eventIndex, mode: 'single', seek: false }, 5000);
  const command = isCharge ? 'Move End to Cursor' : 'Move to Cursor';
  await callIPC('Execute Command', { category: 'Edit', command }, 5000);
}

