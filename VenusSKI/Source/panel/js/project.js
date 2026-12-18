// ── Project sidebar ───────────────────────────────────────────────────────────
let projOpen = false;
const PROJ_SIDEBAR_W = 280;
const workspaceProject = window.venusPanelBridge && window.frameElement?.dataset.id ? parent.VenusProject : null;

function toggleProjPanel() {
  projOpen = !projOpen;
  const sb  = document.getElementById('proj-sidebar');
  const btn = document.getElementById('hd-proj');
  btn?.setAttribute('aria-expanded', String(projOpen));
  if (projOpen) {
    sb.classList.add('open');
    if (btn) btn.classList.add('active');
    renderProjectPanel();
    // Opening the sidebar with nothing cached would only show an empty hint; load the project instead.
    if (!projectContext) refreshProjectPanel();
    wakeProjectWatch();
    postResize(PROJ_SIDEBAR_W);
  } else {
    sb.classList.remove('open');
    if (btn) btn.classList.remove('active');
    postResize(0);
  }
}

// ── Project state panel ───────────────────────────────────────────────────────
function fmtPos(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '—';
  const ticks = Math.round(sec * 10);
  if (!Number.isSafeInteger(ticks)) return '—';
  const m = Math.floor(ticks / 600);
  const s = ((ticks % 600) / 10).toFixed(1);
  return m + ':' + (ticks % 600 < 100 ? '0' : '') + s;
}

const TRACK_ICONS = {
  audio:      '<span style="color:#4caf50">●</span>',
  midi:       '<span style="color:#9c27b0">●</span>',
  folder:     '<span style="color:#ff9800">◈</span>',
  marker:     '<span style="color:#ffc107">◆</span>',
  instrument: '<span style="color:#e91e63">●</span>',
  video:      '<span style="color:#2196f3">■</span>',
};
let _selectedKeys = new Set();
let _selectedTrackKeys = new Set();
let projectSearch = '';
let openBeforeSearch = null;
const searchOpenTracks = new Set();
const searchClosedFolders = new Set();
const fullSearchBranches = new Set();
let projectSelectionAnchor = null;
let projectSelectionQueue = Promise.resolve();
const projectText = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isProjectCycle = event => event.type === 'rangemarker' || event.type === 'marker' && event.length > 0;
const matchesTrack = track => (track.name || '(无名)').toLowerCase().includes(projectSearch);
const matchesEvent = event => (event.name || '(未命名)').toLowerCase().includes(projectSearch);
function updateProjectSearch() {
  if (!projectSearch) {
    openBeforeSearch = getOpenTrackIndices();
    searchOpenTracks.clear();
    searchClosedFolders.clear();
  }
  projectSearch = document.getElementById('proj-search').value.trim().toLowerCase();
  projectSelectionAnchor = null;
  renderProjectPanel();
  if (!projectSearch) openBeforeSearch = null;
}
const collapsedFolders = new Set(); // folder track indices that are collapsed

// Build parent-index map from flat track array using depth info.
// A track's parent is the nearest preceding track with lower depth that is a folder.
function buildParentMap(tracks) {
  const map = {};
  const stack = []; // [{depth, index}]
  for (const tr of tracks) {
    const d = tr.depth || 0;
    while (stack.length && stack[stack.length - 1].depth >= d) stack.pop();
    map[tr.index] = stack.length ? stack[stack.length - 1].index : null;
    if (tr.type === 'folder') stack.push({ depth: d, index: tr.index });
  }
  return map;
}

// Returns false if any ancestor folder is collapsed.
function isTrackVisible(idx, parentMap, closedFolders) {
  let p = parentMap[idx];
  while (p != null) {
    if (closedFolders.has(p)) return false;
    p = parentMap[p];
  }
  return true;
}

function getOpenTrackIndices() {
  const open = new Set();
  document.querySelectorAll('.proj-events.open').forEach(el => {
    const m = el.id.match(/^evs-(\d+)$/);
    if (m) open.add(Number(m[1]));
  });
  return open;
}

// Marker numbers (the ID column of Nuendo's marker window) are not part of the project snapshot. They are read
// from Nuendo's marker API and paired with snapshot events by start time and length; an event that does not pair
// with exactly one marker shows no number rather than a guessed one. They are read again only when the marker
// layout (track names, positions, lengths) changes, since a renamed marker keeps its number.
let markerIdsKey = null;
let markerIdsToken = 0;
let markerIds = new Map();   // track index -> Map(event index -> marker id)
const markerLayoutKey = snap => JSON.stringify(snap.tracks.filter(track => track.type === 'marker')
  .map(track => [track.index, track.name, (track.events || []).map(event => [event.position, event.length])]));
async function readMarkerIds(snap) {
  const get = async path => {
    const reply = await VenusProject.read('projects/active/' + path);
    if (!(reply?.status >= 200 && reply.status < 300)) throw new Error('markerRequestFailed');
    return typeof reply.body === 'string' ? (reply.body ? JSON.parse(reply.body) : null) : reply.body;
  };
  const local = snap.tracks.filter(track => track.type === 'marker');
  const result = new Map();
  if (!local.length) return result;
  const remote = await get('tracks/marker-tracks');
  if (!Array.isArray(remote)) return result;
  for (const [order, track] of local.entries()) {
    const named = remote.filter(item => item.title === track.name);
    const peer = named.length === 1 ? named[0] : remote.length === local.length ? remote[order] : null;
    if (!peer) continue;
    const cycles = await get('tracks/marker-tracks/' + peer.id + '/cycle-markers') || [];
    // Nuendo 15.0 answers 404 for position markers, so they are optional and simply carry no number then.
    const points = await get('tracks/marker-tracks/' + peer.id + '/position-markers').catch(() => []) || [];
    const rows = [...cycles.map(m => ({ id: m.id, start: m.start, length: m.stop - m.start })),
                  ...points.map(m => ({ id: m.id, start: m.position ?? m.start, length: 0 }))];
    const ids = new Map();
    (track.events || []).forEach((event, index) => {
      const length = event.length > 0 ? event.length : 0;
      const hits = rows.filter(row => Math.abs(row.start - event.position) < 0.0005 && Math.abs(row.length - length) < 0.0005);
      if (hits.length === 1) ids.set(index, hits[0].id);
    });
    result.set(track.index, ids);
  }
  return result;
}
function refreshMarkerIds(snap, force = false) {
  const key = markerLayoutKey(snap);
  if (!force && key === markerIdsKey) return;
  // Numbers paired with the old layout may now sit on different rows, so they are dropped until re-read.
  if (key !== markerIdsKey) markerIds = new Map();
  markerIdsKey = key;
  const token = ++markerIdsToken;
  readMarkerIds(snap).then(ids => {
    if (token !== markerIdsToken) return;
    markerIds = ids;
    if (projOpen) renderProjectPanel();
  }).catch(() => { if (token === markerIdsToken) markerIdsKey = null; });
}

function renderProjectPanel() {
  const body = document.getElementById('proj-body');
  if (!body) return;

  if (!projectContext) {
    body.innerHTML = '<div class="proj-empty">暂无数据。请确认 Nuendo 工程已打开。</div>';
    return;
  }

  const snap = _lastProjectSnap;
  if (!snap || !snap.tracks) {
    body.innerHTML = '<div class="proj-empty">缓存中只有文本摘要，点击 ↻ 重新拉取完整数据。</div>';
    return;
  }
  refreshMarkerIds(snap);

  const parentMap = buildParentMap(snap.tracks);
  // Capture open event-list state before overwriting DOM
  const openTracks = projectSearch ? searchOpenTracks : openBeforeSearch || getOpenTrackIndices();
  const closedFolders = projectSearch ? searchClosedFolders : collapsedFolders;
  const included = new Set();
  fullSearchBranches.clear();
  if (projectSearch) {
    for (const track of snap.tracks) {
      if (track.type === 'device') continue;
      if (matchesTrack(track) || fullSearchBranches.has(parentMap[track.index])) fullSearchBranches.add(track.index);
      if (!fullSearchBranches.has(track.index) && !(track.events || []).some(matchesEvent)) continue;
      for (let idx = track.index; idx != null && !included.has(idx); idx = parentMap[idx]) included.add(idx);
    }
  }

  _selectedKeys = new Set(snap.tracks.flatMap(track => (track.events || []).flatMap((event, index) => event.selected ? [track.index + '-' + index] : [])));
  let html = '';
  for (const tr of snap.tracks) {
    if (tr.type === 'device') continue;   // hide from visual sidebar; Agent context retains these
    if (projectSearch && !included.has(tr.index)) continue;
    if (!isTrackVisible(tr.index, parentMap, closedFolders)) continue;

    const isFolder = tr.type === 'folder';
    const icon = TRACK_ICONS[tr.type] || '▪';
    const evs  = tr.events || [];
    const showAll = !projectSearch || fullSearchBranches.has(tr.index);
    const hasEvs = evs.length > 0;
    const indent = (tr.depth || 0) * 14;
    const trkSelCls = _selectedTrackKeys.has(tr.index) ? ' trk-selected' : '';

    // Arrow: folder always has expand/collapse arrow; other tracks only when they have events
    let arrowSpan;
    if (isFolder) {
      const expanded = !closedFolders.has(tr.index);
      arrowSpan = `<span class="proj-track-arrow${expanded ? ' open' : ''}" id="arrow-${tr.index}" onclick="toggleFolderCollapse(${tr.index},event)" title="展开/折叠子轨">▶</span>`;
    } else if (hasEvs) {
      arrowSpan = `<span class="proj-track-arrow${openTracks.has(tr.index) ? ' open' : ''}" id="arrow-${tr.index}" onclick="event.stopPropagation();toggleTrackEvs(${tr.index})" title="展开/折叠事件">▶</span>`;
    } else {
      arrowSpan = '<span style="width:14px"></span>';
    }

    html += `<div class="proj-track" style="padding-left:${indent}px">
      <div class="proj-track-hd${trkSelCls}" onclick="handleTrackClick(${tr.index},'${tr.type}',event)" title="点击选中 | Ctrl+点击切换追加/取消">
        <span class="proj-track-ic">${icon}</span>
        <span class="proj-track-name">${projectText(tr.name || '(无名)')}</span>
        <span class="proj-track-type">${tr.type}</span>
        <span class="proj-track-cnt">${hasEvs ? evs.length + ' ev' : ''}</span>
        ${tr.type === 'marker' && evs.some(e => isProjectCycle(e) && (showAll || matchesEvent(e))) ? `<button type="button" class="proj-mark-all" onclick="event.stopPropagation();selectProjectTrackMarkers(${tr.index})">${projectSearch ? '全选匹配标记' : '全选循环标记'}</button>` : ''}
        ${arrowSpan}
      </div>`;
    if (hasEvs) {
      html += `<div class="proj-events${openTracks.has(tr.index) ? ' open' : ''}" id="evs-${tr.index}">`;
      for (let ei = 0; ei < evs.length; ei++) {
        const e = evs[ei];
        if (!showAll && !matchesEvent(e)) continue;
        const posStr = fmtPos(e.position);
        const lenStr = e.length > 0 ? fmtPos(e.length) : '';
        const selCls = _selectedKeys.has(`${tr.index}-${ei}`) ? ' selected' : '';
        html += `<div class="proj-event${selCls}" data-key="${tr.index}-${ei}" onclick="seekToEvent(${tr.index},${ei},event)" title="点击跳转并选中 | Ctrl+点击切换追加/取消">
          ${markerIds.get(tr.index)?.has(ei) ? `<span class="proj-event-id">${markerIds.get(tr.index).get(ei)}</span>` : ''}
          <span class="proj-event-name">${projectText(e.name || '(未命名)')}</span>
          <span class="proj-event-pos">${posStr}</span>
          ${lenStr ? `<span class="proj-event-len">${lenStr}</span>` : ''}
        </div>`;
      }
      html += '</div>';
    }
    html += '</div>';
  }
  body.innerHTML = html || (projectSearch ? '<div class="proj-empty">没有匹配的轨道或事件</div>' : '');
}

let projectNoteTimer = null;
function showProjectNote(text) {
  const note = document.getElementById('proj-note');
  if (!note) return;
  note.textContent = text;
  note.hidden = false;
  clearTimeout(projectNoteTimer);
  projectNoteTimer = setTimeout(() => { note.hidden = true; }, 8000);
}

// Repaints only the selection, so rows under the pointer are not rebuilt between clicks.
function paintProjectSelection() {
  const snap = _lastProjectSnap;
  if (!snap?.tracks) return;
  _selectedKeys = new Set(snap.tracks.flatMap(track => (track.events || []).flatMap((event, index) => event.selected ? [track.index + '-' + index] : [])));
  for (const node of document.querySelectorAll('#proj-body .proj-event[data-key]')) {
    const on = _selectedKeys.has(node.dataset.key);
    node.classList.toggle('selected', on);
  }
}

async function selectProjectEvents(trackIndex, indices, mode, seek = true) {
  const perform = async () => {
    // A project read that started before this change would bring back the old selection; see readProjectSnapshot.
    projectWatch.localEpoch++;
    projectWatch.selecting++;
    let done = 0;
    try {
      for (let index = 0; index < indices.length; index++, done++) {
        const eventIndex = indices[index];
        const selected = _lastProjectSnap?.tracks.find(track => track.index === trackIndex)?.events?.[eventIndex]?.selected;
        const currentMode = index ? 'append' : mode === 'toggle' ? selected ? 'deselect' : 'append' : mode;
        const result = await callIPC('Select And Seek Event', { track_index: trackIndex, event_index: eventIndex,
          mode: currentMode, seek: seek && index === indices.length - 1 }, 8000);
        if (!result?.success) throw Error(result?.error || 'selectionFailed');
        if (currentMode === 'single') for (const track of _lastProjectSnap?.tracks || []) for (const event of track.events || []) event.selected = false;
        const event = _lastProjectSnap?.tracks.find(track => track.index === trackIndex)?.events?.[eventIndex];
        if (event) event.selected = currentMode !== 'deselect';
      }
    } catch (error) {
      addLog('selectProjectEvents', error.message);
      // Selection is applied one event at a time, so a failure leaves the earlier ones selected; say where it stopped.
      showProjectNote(indices.length > 1
        ? `已选中前 ${done} 条，第 ${done + 1} 条没有选上（${error.message}），后面的未处理。`
        : `选择没有成功（${error.message}）。`);
    }
    finally {
      projectWatch.selecting--;
      projectWatch.localEpoch++;
      projectWatch.localAt = Date.now();
    }
    paintProjectSelection();
    window.dispatchEvent(new CustomEvent('project-selection-changed',{detail:{selectionOnly:true}}));
  };
  projectSelectionQueue = projectSelectionQueue.then(perform, perform);
  return projectSelectionQueue;
}
async function seekToEvent(trackIndex, eventIndex, clickEvt) {
  const mode = clickEvt?.ctrlKey ? 'toggle' : 'single';
  let indices = [eventIndex];
  if (clickEvt?.shiftKey && projectSelectionAnchor?.track === trackIndex) {
    const start = Math.min(projectSelectionAnchor.index, eventIndex), end = Math.max(projectSelectionAnchor.index, eventIndex);
    const track = _lastProjectSnap?.tracks.find(item => item.index === trackIndex);
    indices = (track?.events || []).flatMap((event, index) => index >= start && index <= end && isProjectCycle(event) && (fullSearchBranches.has(trackIndex) || matchesEvent(event)) ? [index] : []);
  }
  projectSelectionAnchor = { track: trackIndex, index: eventIndex };
  return selectProjectEvents(trackIndex, indices, clickEvt?.shiftKey ? clickEvt.ctrlKey ? 'append' : 'single' : mode);
}
async function selectProjectTrackMarkers(trackIndex) {
  const track = _lastProjectSnap?.tracks.find(track => track.index === trackIndex);
  const indices = (track?.events || []).flatMap((event, index) => isProjectCycle(event) && (fullSearchBranches.has(trackIndex) || matchesEvent(event)) ? [index] : []);
  if (indices.length) { projectSelectionAnchor = { track: trackIndex, index: indices[0] }; return selectProjectEvents(trackIndex, indices, 'single', false); }
}
async function clearProjectSelection() {
  if (workspaceProject) return parent.clearProjectSelection();
  for (const track of _lastProjectSnap?.tracks || []) for (let index = 0; index < (track.events || []).length; index++) {
    if (track.events[index].selected && isProjectCycle(track.events[index])) await selectProjectEvents(track.index, [index], 'deselect', false);
  }
}

async function handleTrackClick(idx, type, clickEvt) {
  let mode;
  if (clickEvt && clickEvt.ctrlKey) {
    mode = _selectedTrackKeys.has(idx) ? 'deselect' : 'append';
  } else {
    mode = 'single';
  }
  if (type !== 'folder') {
    toggleTrackEvs(idx); // expand/collapse event list for non-folder tracks
  }
  // folder click = select only; collapse is controlled by the arrow button separately
  if (mode === 'single')    { _selectedTrackKeys.clear(); _selectedTrackKeys.add(idx); }
  else if (mode === 'append')   { _selectedTrackKeys.add(idx); }
  else if (mode === 'deselect') { _selectedTrackKeys.delete(idx); }
  renderProjectPanel();
  try {
    await callIPC('Select And Seek Event', { track_index: idx, event_index: -1, mode }, 4000);
    addLog('selectTrack', `track=${idx} type=${type} mode=${mode}`);
  } catch (e) {
    addLog('selectTrack', '错误: ' + e.message);
  }
}

function toggleTrackEvs(idx) {
  const evs   = document.getElementById('evs-' + idx);
  const arrow = document.getElementById('arrow-' + idx);
  if (!evs) return;
  const open = evs.classList.toggle('open');
  if (projectSearch) {
    if (open) searchOpenTracks.add(idx);
    else searchOpenTracks.delete(idx);
  }
  if (arrow) arrow.classList.toggle('open', open);
}

// Called by the ▶ arrow on folder tracks only; does NOT trigger row selection.
function toggleFolderCollapse(idx, evt) {
  evt.stopPropagation();
  const closed = projectSearch ? searchClosedFolders : collapsedFolders;
  if (closed.has(idx)) {
    closed.delete(idx);
  } else {
    closed.add(idx);
  }
  renderProjectPanel();
}

async function refreshProjectPanel() {
  if (workspaceProject) return parent.refreshProjectPanel();
  const btn = document.querySelector('.proj-refresh');
  if (btn) btn.textContent = '…';
  try {
    const snap = await readProjectSnapshot({ force: true });
    projectSelectionAnchor = null;
    refreshMarkerIds(snap, true);
    renderProjectPanel();
  } catch (e) {
    const body = document.getElementById('proj-body');
    if (body) body.innerHTML = '<div class="proj-empty">拉取失败: ' + projectText(e.message) + '</div>';
  } finally {
    if (btn) btn.textContent = '↻';
  }
}

// ── Project context helpers ───────────────────────────────────────────────────

function buildContextFromSnapshot(snap) {
  if (!snap || !snap.success) return null;
  const tracks = snap.tracks || [];
  const t = new Date().toLocaleTimeString();
  let ctx = `当前工程状态（${t}）\n`;
  ctx += `轨道总数：${tracks.length}（含 device 路由轨）\n`;
  ctx += `注意：event 详情未预加载，需要时请主动调用 Project Snapshot 工具读取。\n`;
  for (const tr of tracks) {
    const evs = tr.events || [];
    const indent = '  '.repeat((tr.depth || 0) + 1);
    ctx += `${indent}[${tr.index}] ${tr.type} "${tr.name}"`;
    if (evs.length) ctx += `  (${evs.length} 个 event，未展开)`;
    ctx += '\n';
  }
  return ctx;
}

// ── Project layer ─────────────────────────────────────────────────────────────
// The project state panel owns the page's view of the open project: the latest snapshot, the single transport to
// Nuendo's HTTP API, and the watch that keeps both current. Tools read through it instead of opening their own.
//
// Watching runs only while someone looks at the project (this panel, marker selection mode, or a tool holding a
// watch). Each round waits for the previous one, so slow answers never pile up. Change notices from Nuendo trigger a
// re-read; while the panel is open a periodic re-read also catches changes that send no notice, such as selection,
// spaced by how long a read takes so large projects are asked less often. Failed rounds back off and recover.
const PROJECT_POLL_MS = 600;
const PROJECT_RECHECK_MS = 2000;
const PROJECT_BACKOFF_MAX_MS = 5000;
const PROJECT_REOBSERVE_MS = 3000;
// Selection made from this page is applied to the cached snapshot at once; reads are held back meanwhile.
const PROJECT_SELECTION_SETTLE_MS = 1500;
const projectWatch = {
  timer: null, active: false, holders: new Set(), dirty: true, failures: 0,
  readAt: 0, readCost: 0, observeAt: 0, structure: null, reading: null,
  localEpoch: 0, selecting: 0, localAt: 0,
  // Reads are numbered when they start; an answer older than the one already shown is dropped.
  readSeq: 0, adoptedSeq: 0,
  // Content of the cached snapshot without selection, computed once per adopted snapshot.
  contentKey: null,
};
const projectSelectionBusy = () => projectWatch.selecting > 0 || Date.now() - projectWatch.localAt < PROJECT_SELECTION_SETTLE_MS;
const projectContent = tracks => JSON.stringify(tracks.map(track =>
  ({ ...track, events: (track.events || []).map(({ selected, ...event }) => event) })));
const projectSelection = tracks => JSON.stringify(tracks.map(track => (track.events || []).map(event => !!event.selected)));
const projectWatched = () => projOpen || projectWatch.holders.size > 0;
const projectStructure = snap => JSON.stringify(snap.tracks.map(track => [track.index, (track.events || []).length]));

// Accepts a snapshot from any reader so the cache, the Agent context and the panel stay one picture.
// Compared with the cache as it stands now, which already holds selection made from this page, so that selection
// coming back from Nuendo is not a change. Only a change of names, positions or tracks rebuilds the list and asks
// the naming tool for a full re-read; a selection change repaints the selection and asks for a selection read.
function adoptProjectSnapshot(snap) {
  if (!snap?.success || !Array.isArray(snap.tracks)) return false;
  const previous = _lastProjectSnap?.tracks;
  const content = projectContent(snap.tracks);
  const contentChanged = !previous || projectWatch.contentKey !== content;
  const selectionChanged = !previous || projectSelection(previous) !== projectSelection(snap.tracks);
  projectWatch.contentKey = content;
  const changed = contentChanged || selectionChanged;
  const structure = projectStructure(snap);
  // New tracks or events are not yet observed by Nuendo's change notices.
  if (projectWatch.structure !== null && structure !== projectWatch.structure) observeProject();
  projectWatch.structure = structure;
  projectWatch.dirty = false;
  projectWatch.readAt = Date.now();
  _lastProjectSnap = snap;
  _lastSnapTime = new Date().toLocaleTimeString();
  projectContext = buildContextFromSnapshot(snap);
  if (contentChanged) {
    if (projOpen) renderProjectPanel();
    window.dispatchEvent(new CustomEvent('project-selection-changed'));
  } else if (selectionChanged) {
    if (projOpen) paintProjectSelection();
    window.dispatchEvent(new CustomEvent('project-selection-changed', { detail: { selectionOnly: true } }));
  }
  if (changed) window.dispatchEvent(new CustomEvent('project-snapshot-changed'));
  return changed;
}

// One read at a time; callers arriving meanwhile share it.
function readProjectSnapshot({ force = false } = {}) {
  if (projectWatch.reading && !force) return projectWatch.reading;
  const reading = (async () => {
    const started = performance.now(), epoch = projectWatch.localEpoch, seq = ++projectWatch.readSeq;
    const snap = await callIPC('Project Snapshot', {}, 8000);
    projectWatch.readCost = performance.now() - started;
    if (!snap?.success || !Array.isArray(snap.tracks)) throw Error(snap?.error || 'projectReadFailed');
    // A forced read and a watch read can overlap; the one that started later is the newer picture.
    if (seq < projectWatch.adoptedSeq) return _lastProjectSnap;
    // Selection was changed from this page while the read was under way: its answer may predate that change.
    if (_lastProjectSnap && (epoch !== projectWatch.localEpoch || projectWatch.selecting)) {
      projectWatch.dirty = true;
      return _lastProjectSnap;
    }
    projectWatch.adoptedSeq = seq;
    adoptProjectSnapshot(snap);
    return snap;
  })();
  projectWatch.reading = reading;
  reading.finally(() => { if (projectWatch.reading === reading) projectWatch.reading = null; }).catch(() => {});
  return reading;
}

function observeProject() {
  projectWatch.observeAt = Date.now();
  return callIPC('Observe CmObject', {}, 5000).catch(() => {});
}

function scheduleProjectWatch(delay) {
  if (projectWatch.timer) clearTimeout(projectWatch.timer);
  projectWatch.timer = setTimeout(projectWatchRound, delay);
}

async function projectWatchRound() {
  projectWatch.timer = null;
  if (!projectWatched()) { projectWatch.active = false; projectWatch.dirty = true; return; }
  let delay = PROJECT_POLL_MS;
  try {
    if (!_agentRunning) {
      const r = await callIPC('Poll CmObject', {}, 1500);
      if (!r?.success) throw Error(r?.error || 'pollFailed');
      if (r.updates?.length) projectWatch.dirty = true;
      // Nuendo drops every observer when the project closes or changes; register again and re-read.
      if (r.active === false && Date.now() - projectWatch.observeAt >= PROJECT_REOBSERVE_MS) {
        await observeProject();
        projectWatch.dirty = true;
      }
      const recheck = Math.max(PROJECT_RECHECK_MS, projectWatch.readCost * 20);
      if (!projectSelectionBusy() && (projectWatch.dirty || projOpen && Date.now() - projectWatch.readAt >= recheck)) {
        if (!projectWatched()) { projectWatch.active = false; projectWatch.dirty = true; return; }
        await readProjectSnapshot();
      }
      projectWatch.failures = 0;
    }
  } catch (e) {
    projectWatch.failures++;
    delay = Math.min(PROJECT_POLL_MS * 2 ** projectWatch.failures, PROJECT_BACKOFF_MAX_MS);
  }
  if (!projectWatched()) { projectWatch.active = false; projectWatch.dirty = true; return; }
  scheduleProjectWatch(delay);
}

// Starts the watch when a viewer appears; the round itself stops once nobody is left.
function wakeProjectWatch() {
  if (!projectWatched() || projectWatch.active) return;
  projectWatch.active = true;
  projectWatch.failures = 0;
  scheduleProjectWatch(0);
}

// A snapshot that may be stale because nobody was watching is re-read before use.
async function ensureProjectFresh() {
  if (workspaceProject) {
    const snap = await workspaceProject.fresh();
    projectContext = buildContextFromSnapshot(snap);
    return snap;
  }
  if (projectWatch.active && !projectWatch.dirty && _lastProjectSnap) return _lastProjectSnap;
  try { return await readProjectSnapshot(); } catch (_) { return _lastProjectSnap; }
}

const VenusProject = globalThis.VenusProject = workspaceProject || {
  host: new VenusHostTransport.HostTransport(callIPC),
  // GET only; writes belong to the tool that owns them and go through `host` with its own binding.
  async read(path) {
    try { return await this.host.request({ method: 'GET', path }); } catch (error) {
      // The bridge can be re-registered by another user of this transport; one retry picks up the new binding.
      if (error.message !== 'hostContextChanged') throw error;
      return this.host.request({ method: 'GET', path });
    }
  },
  snapshot: () => _lastProjectSnap,
  fresh: ensureProjectFresh,
  selectionSettled: () => projectSelectionQueue,
  refresh: () => readProjectSnapshot({ force: true }),
  adopt: adoptProjectSnapshot,
  watch(holder) { projectWatch.holders.add(holder); wakeProjectWatch(); },
  unwatch(holder) { projectWatch.holders.delete(holder); },
};

async function initProjectContext() {
  try {
    const snap = await ensureProjectFresh();
    if (!snap) return;
    addChat('a', `📋 工程已加载：${snap.tracks.length} 条轨道`, 'act');
  } catch (e) {
    projectContext = null;
  }
}

function startEventPoller() {
  if (workspaceProject) return;
  observeProject();
  wakeProjectWatch();
}

function summarizeToolResult(origName, resultStr) {
  let p; try { p = JSON.parse(resultStr); } catch { return '↳ ' + resultStr.slice(0, 60); }
  if (!p.success) return '↳ 失败: ' + (p.error || p.message || '').toString().slice(0, 80);
  if (typeof p.count === 'number' && p.tracks)    return '↳ ' + p.count + ' 条轨道';
  if (typeof p.count === 'number')                return '↳ 成功 (' + p.count + ' 项)';
  if (Array.isArray(p.markers))                   return '↳ ' + p.markers.length + ' 个标记';
  if (Array.isArray(p.channels))                  return '↳ ' + p.channels.length + ' 个通道';
  if (typeof p.tempo === 'number')                return '↳ ' + Math.round(p.tempo * 10) / 10 + ' BPM';
  if (typeof p.position === 'number')             return '↳ 位置 ' + (Math.round(p.position * 100) / 100) + 's';
  if (typeof p.playing === 'boolean')             return '↳ ' + (p.playing ? '播放中' : '已停止');
  if (p.version)                                  return '↳ v' + p.version;
  if (p.categories)                               return '↳ 指令列表已返回';
  return '↳ 成功';
}

let agentTurn = null;
let historyScope = '';
function sharingProject() {
  return !!document.getElementById('agent-share')?.checked;
}
function modelEndpoint(prov) {
  return prov.id === 'custom' ? (panelSettings.getItem('venus_endpoint_custom') || '') : prov.endpoint;
}
let lastDestination;
function updateAgentDisclosure() {
  const label = document.getElementById('agent-disclosure');
  if (!label) return;
  const provider = getCurrentProvider();
  const target = modelEndpoint(provider);
  if (lastDestination !== undefined && lastDestination !== target && sharingProject()) {
    document.getElementById('agent-share').checked = false;
    newConversation();
  }
  lastDestination = target;
  let destination = '未设置端点';
  try { destination = new URL(modelEndpoint(provider)).host; } catch {}
  label.textContent = destination + (sharingProject()
    ? ' 将收到对话、系统提示、轨道名、类型、事件数量和工具结果。工具可读写工程。'
    : ' 仅接收对话和系统提示。工程工具已关闭。') + ' 切换权限会开始新对话。';
}
function changeAgentPrivacy() {
  newConversation();
  updateAgentDisclosure();
}

function showAgentRunning(running) {
  _agentRunning = running;
  document.getElementById('send-btn').style.display = running ? 'none' : '';
  document.getElementById('stop-btn').style.display = running ? '' : 'none';
}

async function sendAgent() {
  if (agentTurn) return;
  const input = document.getElementById('agent-inp');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  addChat('u', text);

  const prov = getCurrentProvider();
  const apiKey = agentKey(prov.id) || '';
  if (!apiKey && prov.id !== 'custom') {
    addChat('a', '请先在设置中配置 ' + prov.name + ' 的 API Key。');
    return;
  }
  updateAgentDisclosure();
  const share = sharingProject();
  const endpoint = modelEndpoint(prov);
  const scope = JSON.stringify([share, prov.id, endpoint]);
  if (historyScope !== scope) chatHistory = [];
  historyScope = scope;
  const turn = {
    controller: new AbortController(),
    resumeHistory: chatHistory.slice(),
    thinkId: 'think_' + Date.now()
  };
  agentTurn = turn;
  showAgentRunning(true);
  const {signal} = turn.controller;
  try {
    const _basePrompt = panelSettings.getItem('venus_sysprompt') ||
      document.getElementById('sp-sysprompt')?.value ||
      '你是 Venus Agent，负责控制 Nuendo DAW。\n' +
      '\n' +
      '【操作规则】\n' +
      '1. 主动调用工具完成任务，不要询问用户"是否需要我执行"。\n' +
      '2. 工具返回 {"success":true} 表示成功；{"success":false} 表示失败，告知用户失败原因，不要追问 API 格式。\n' +
      '3. 回答简洁，执行完毕后用一句话报告结果，不做冗长解释或道歉。\n' +
      '\n' +
      '【轨道索引规则】\n' +
      '- 工程状态中的 index 字段是 0-based 轨道编号（index=0 是第一条轨道，index=1 是第二条，以此类推）。\n' +
      '- 执行 Set_Volume、Set_Pan、Mute/Solo 等操作时，track_index 参数必须使用 index 值（不是轨道名称）。\n' +
      '- folder 轨的子轨有各自独立的 index，直接使用子轨自己的 index 操作。\n' +
      '- device 轨是内部路由轨，用户通常不需要操作，跳过即可。\n' +
      '\n' +
      '【工具调用时机】\n' +
      '- 需要最新工程结构（轨道列表 + Event 详情）时 → 调用 Project_Snapshot。\n' +
      '- 需要最新 Marker 列表时 → 调用 List_Markers。\n' +
      '- 执行了修改操作后，若需确认结果 → 调用 Project_Snapshot 验证。\n' +
      '- Event 详情在工程上下文中未预加载，需要时主动调用 Project_Snapshot 读取。';
    if (share) await ensureProjectFresh();
    if (signal.aborted) return;
    const sysPrompt = !share ? (panelSettings.getItem('venus_sysprompt') || '你是 Venus Agent。当前只聊天，不能读取或操作工程。') : projectContext
      ? _basePrompt + '\n\n---\n' + projectContext
      : _basePrompt;
    const customModel = panelSettings.getItem('venus_model_custom_' + prov.id) || '';
    const model = customModel || getPresetModel(prov);
    const maxTokens = parseInt(panelSettings.getItem('venus_max_tokens') || '4096');
    const tools = share ? buildToolSchemas(prov.type) : [];

    // chatHistory is stored in Anthropic format (most expressive)
    chatHistory.push({ role: 'user', content: text });
    // Trim history by whole rounds to avoid orphaned tool_result (API error)
    if (chatHistory.length > 60) {
      chatHistory = chatHistory.slice(-60);
      // Walk forward until we reach a plain user message (not a tool_result block)
      let start = 0;
      while (start < chatHistory.length) {
        const msg = chatHistory[start];
        if (msg.role === 'user') {
          const c = msg.content;
          if (typeof c === 'string') break;
          if (Array.isArray(c) && c.some(b => b.type !== 'tool_result')) break;
        }
        start++;
      }
      if (start > 0) chatHistory = chatHistory.slice(start);
    }

    const thinkId = turn.thinkId;
    addChat('a', '思考中...', 'act', thinkId);

    const MAX_ITER = 10;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      if (signal.aborted) return;
      // Build provider-specific message array
      const msgs = prov.type === 'anthropic' ? chatHistory : toOpenAIMessages(chatHistory, endpoint);

      let data;
      let renderedDelta = false;
      const appendDelta = delta => {
        const el = document.getElementById(thinkId);
        if (signal.aborted || !el || !delta) return;
        if (!renderedDelta) el.textContent = '';
        el.textContent += delta;
        renderedDelta = true;
        document.getElementById('chat').scrollTop = 999999;
      };
      try {
        if (prov.type === 'anthropic') {
          data = await callAnthropicStream(
            prov.endpoint, apiKey, model, sysPrompt, msgs, maxTokens, tools, appendDelta, signal
          );
        } else {
          data = await callOpenAICompatStream(
            endpoint, apiKey, model, sysPrompt, msgs, maxTokens, tools, appendDelta, signal
          );
        }
      } catch (e) {
        if (signal.aborted) return;
        const thinkEl = document.getElementById(thinkId);
        if (thinkEl) thinkEl.closest('.msg').remove();
        addChat('a', '网络错误: ' + e.message);
        return;
      }

      if (signal.aborted) return;
      if (data.error) {
        const thinkEl = document.getElementById(thinkId);
        if (thinkEl) thinkEl.closest('.msg').remove();
        addChat('a', '错误: ' + (data.error.message || JSON.stringify(data.error)));
        return;
      }

      // ── Extract tool calls & text from response ───────────────────────────
      let textContent = '';
      let toolCalls = [];   // [{id, name, input}]

      if (prov.type === 'anthropic') {
        const content = data.content || [];
        for (const blk of content) {
          if (blk.type === 'text') textContent += blk.text;
          else if (blk.type === 'tool_use') toolCalls.push({ id: blk.id, name: blk.name, input: blk.input });
        }
        chatHistory.push({ role: 'assistant', content });
      } else {
        const choice = data.choices?.[0];
        const msg = choice?.message || {};
        textContent = msg.content || '';
        if (msg.tool_calls) {
          toolCalls = msg.tool_calls.map(tc => ({
            id: tc.id,
            name: tc.function.name,
            input: (() => { try { return JSON.parse(tc.function.arguments || '{}'); } catch { return {}; } })(),
          }));
        }
        // Store as Anthropic format so toOpenAIMessages can re-convert next loop
        const assistant = { role: 'assistant', content: [
          ...(textContent ? [{ type: 'text', text: textContent }] : []),
          ...toolCalls.map(tc => ({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input })),
        ]};
        chatHistory.push(assistant);
        if (msg.extra_content?.google?.thought_signature ||
            msg.tool_calls?.some(call => call.extra_content?.google?.thought_signature)) {
          signedAssistantReplies.set(assistant, { endpoint, reply:{ ...msg, role:'assistant' } });
        }
      }

      if (!share && toolCalls.length) {
        chatHistory = turn.resumeHistory;
        document.getElementById(thinkId)?.closest('.msg')?.remove();
        addChat('a', '工程工具已关闭，未执行模型请求的操作。');
        return;
      }
      // ── No tool calls → final answer ─────────────────────────────────────
      if (toolCalls.length === 0) {
        const thinkEl = document.getElementById(thinkId);
        if (renderedDelta && thinkEl) {
          // Text was already streamed into thinkEl — finalize it as a normal bubble
          thinkEl.className = 'bubble';
          if (!thinkEl.textContent.trim()) thinkEl.closest('.msg').remove();
        } else {
          if (thinkEl) thinkEl.closest('.msg').remove();
          if (textContent) addChat('a', textContent);
        }
        return;
      }

      // ── Show any intermediate text ────────────────────────────────────────
      if (textContent) {
        const thinkEl = document.getElementById(thinkId);
        if (thinkEl) thinkEl.textContent = textContent;
        else addChat('a', textContent);
      }

      // ── Execute tool calls sequentially ──────────────────────────────────
      const toolResults = [];
      for (const tc of toolCalls) {
        const origName = resolveToolName(tc.name);
        const thinkEl = document.getElementById(thinkId);
        if (thinkEl) thinkEl.textContent = '⚙ ' + origName + '...';
        // Show tool invocation as a distinct chat bubble
        const inputSummary = tc.input && Object.keys(tc.input).length
          ? ' ' + JSON.stringify(tc.input).slice(0, 80)
          : '';
        addChat('a', '⚙ ' + origName + inputSummary, 'act tool-call');
        addLog('🔧 ' + origName, JSON.stringify(tc.input).slice(0, 120));

        let resultStr;
        try {
          const ipcRes = await callIPC(origName, tc.input, 30000, 'agent');
          resultStr = typeof ipcRes === 'string' ? ipcRes : JSON.stringify(ipcRes);
        } catch (e) {
          resultStr = JSON.stringify({ success: false, error: e.message });
        }
        if (signal.aborted) return;
        addLog('  ↳ ' + origName, resultStr.slice(0, 200));
        addChat('a', summarizeToolResult(origName, resultStr), 'act tool-result');
        toolResults.push({ id: tc.id, content: resultStr });
      }

      // ── Append tool results to history (Anthropic format) ─────────────────
      chatHistory.push({
        role: 'user',
        content: toolResults.map(r => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })),
      });
      // A later cancellation keeps completed tool rounds and drops partial calls.
      turn.resumeHistory = chatHistory.slice();

      // Update indicator and loop
      const thinkEl = document.getElementById(thinkId);
      if (thinkEl) thinkEl.textContent = '处理结果中...';
    }

    // MAX_ITER exceeded
    const thinkEl = document.getElementById(thinkId);
    if (thinkEl) thinkEl.closest('.msg').remove();
    addChat('a', '已达最大工具调用轮次（' + MAX_ITER + '），任务结束。');
  } catch (error) {
    if (!turn.controller.signal.aborted) {
      document.getElementById(turn.thinkId)?.closest('.msg')?.remove();
      addChat('a', '运行错误: ' + error.message);
    }
  } finally {
    if (agentTurn === turn) {
      agentTurn = null;
      showAgentRunning(false);
    }
  }
}

function stopAgent(notify = true) {
  if (agentTurn) {
    agentTurn.controller.abort();
    chatHistory = agentTurn.resumeHistory;
    document.getElementById(agentTurn.thinkId)?.closest('.msg')?.remove();
    agentTurn = null;
    showAgentRunning(false);
  }
  // Only the Agent's own tool calls are abandoned; the project panel and tools keep theirs.
  cancelIPC('agent', { success: false, error: 'agent_stopped' });
  if (notify) addChat('a', 'Agent 已停止。');
}
window.addEventListener('pagehide', () => { if (agentTurn) stopAgent(false); });

function newConversation() {
  if (agentTurn) stopAgent(false);
  chatHistory = [];
  projectContext = null;
  const chat = document.getElementById('chat');
  const prov = getCurrentProvider();
  chat.innerHTML = `<div class="msg a"><div class="bubble">新对话已开始（${prov.name}）。描述你想在 Nuendo 中完成的任务。</div><div class="msg-t">${now()}</div></div>`;
  if (sharingProject()) { initProjectContext(); startEventPoller(); }
}

// Auto-init on page load (Nuendo may already have a project open)
window.addEventListener('load', () => {
  updateAgentDisclosure();
  if (!panelBridge || !document.getElementById('chat')) return;
  setTimeout(() => {
    if (sharingProject()) { initProjectContext(); startEventPoller(); }
  }, 1500);  // wait for WebView2 bridge to settle
});

function handleKey(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAgent(); }
}

