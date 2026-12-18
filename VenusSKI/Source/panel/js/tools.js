// ── Tool workspace ────────────────────────────────────────────────────────────
// The tool library is generated from the .tool-view sections in index.html, so a
// new tool only needs its own section (data-tool / data-cat / data-name /
// data-desc / data-keywords) and, optionally, an icon below.

// Display order of categories. Categories without tools are not rendered.
const TOOL_CATS = [['align', '对齐'], ['batch', '批处理'], ['edit', '编辑'], ['export', '导出'], ['engine', '引擎']];
const TOOL_CAT_OTHER = '其他';

const TOOL_ICONS = {
  'node-align': '<path d="M13 3v18"/><path d="M2.5 12h2l1.8-4 2.2 8 1.8-4H13"/><rect x="13" y="6" width="8" height="4" rx="1"/><rect x="13" y="14" width="6" height="4" rx="1"/>',
  'sfx-align':  '<path d="M12 3v18"/><rect x="3" y="6" width="9" height="4" rx="1"/><rect x="12" y="14" width="8" height="4" rx="1"/>',
  'distribute': '<path d="M4 13C11 13 15 9 20 4"/><circle cx="4" cy="19" r="1.4"/><circle cx="7.5" cy="19" r="1.4"/><circle cx="13" cy="19" r="1.4"/><circle cx="20" cy="19" r="1.4"/>',
  'sound-design': '<path d="M3 19c3 0 3-12 6-12s3 8 5.5 8 2.5-4 6.5-4"/><path d="M3 21h18"/>',
  'xy-performance': '<path d="M4 3v17h17M7 15l5-7 5 4"/><circle cx="17" cy="12" r="2"/>',
  'random-container': '<path d="M16 3h5v5"/><path d="M4 20L21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  'default':    '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 12h6M12 9v6"/>'
};
const TOOL_STORAGE_KEY = 'venus_tool';
const TOOL_GROUP_STORAGE_KEY = 'venus_tool_collapsed_categories';
let collapsedToolGroups = new Set();
let activeToolId = null;

function setToolGroupExpanded(group, expanded) {
  group.querySelector('.tw-group-hd').setAttribute('aria-expanded', String(expanded));
  group.querySelector('.tw-group-items').hidden = !expanded;
}

function _toolViews() {
  return Array.from(document.querySelectorAll('#tool-stage > .tool-view'));
}
function _toolIcon(id) {
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (TOOL_ICONS[id] || TOOL_ICONS.default) + '</svg>';
}

function initToolWorkspace() {
  const list = document.getElementById('tool-nav-list');
  if (!list) return;
  const views = _toolViews();
  try {
    const saved = JSON.parse(panelSettings.getItem(TOOL_GROUP_STORAGE_KEY));
    if (Array.isArray(saved)) collapsedToolGroups = new Set(saved);
  } catch (e) { /* Storage may be unavailable. */ }
  const known = new Set(TOOL_CATS.map(c => c[0]));
  const groups = TOOL_CATS.map(([cat, label]) => [cat, label, views.filter(v => v.dataset.cat === cat)]);
  groups.push(['other', TOOL_CAT_OTHER, views.filter(v => !known.has(v.dataset.cat))]);

  let html = '';
  for (const [cat, label, items] of groups) {
    if (!items.length) continue;
    const expanded = !collapsedToolGroups.has(cat);
    const bodyId = 'tool-group-' + cat;
    html += '<div class="tw-group" data-cat="' + cat + '">'
      + '<button type="button" class="tw-group-hd" aria-controls="' + bodyId + '" aria-expanded="' + expanded + '">'
      + '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>'
      + '<span>' + escHtml(label) + '</span><span class="tw-group-count">' + items.length + '</span></button>'
      + '<div class="tw-group-items" id="' + bodyId + '"' + (expanded ? '' : ' hidden') + '>';
    for (const view of items) {
      const id = view.dataset.tool;
      html += '<button type="button" class="tw-item" data-tool="' + escHtml(id) + '">'
        + '<span class="tw-item-ic">' + _toolIcon(id) + '</span>'
        + '<span class="tw-item-tx"><span class="tw-item-name">' + escHtml(view.dataset.name || id) + '</span>'
        + '<span class="tw-item-desc">' + escHtml(view.dataset.desc || '') + '</span></span></button>';
    }
    html += '</div></div>';
  }
  html += '<div class="tw-nav-empty" id="tool-nav-empty" hidden>没有匹配的工具</div>';
  list.innerHTML = html;
  list.addEventListener('click', event => {
    const header = event.target.closest('.tw-group-hd');
    if (header) {
      const group = header.closest('.tw-group');
      const expanded = header.getAttribute('aria-expanded') !== 'true';
      setToolGroupExpanded(group, expanded);
      if (!document.getElementById('tool-search').value.trim()) {
        if (expanded) collapsedToolGroups.delete(group.dataset.cat);
        else collapsedToolGroups.add(group.dataset.cat);
        try {
          panelSettings.setItem(TOOL_GROUP_STORAGE_KEY, JSON.stringify([...collapsedToolGroups]));
        } catch (e) { /* Keep the current layout for this session. */ }
      }
      return;
    }
    const item = event.target.closest('.tw-item');
    if (item) selectTool(item.dataset.tool);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
    const search = document.getElementById('tool-search');
    if (event.target === search && search.value) {
      event.preventDefault();
      search.value = '';
      filterTools('');
      return;
    }
    toggleToolNav(false);
  });

  let saved = null;
  try { saved = panelSettings.getItem(TOOL_STORAGE_KEY); } catch (e) { /* storage unavailable */ }
  const first = views.some(v => v.dataset.tool === saved) ? saved : (views[0] && views[0].dataset.tool);
  if (first) selectTool(first);
}

function selectTool(id) {
  const views = _toolViews();
  const view = views.find(v => v.dataset.tool === id);
  if (!view) return;
  activeToolId = id;
  views.forEach(v => v.classList.toggle('on', v === view));
  document.querySelectorAll('#tool-nav-list .tw-item').forEach(item => {
    const selected = item.dataset.tool === id;
    item.classList.toggle('sel', selected);
    if (selected) item.setAttribute('aria-current', 'true'); else item.removeAttribute('aria-current');
  });
  const name = document.getElementById('tool-switch-name');
  const icon = document.getElementById('tool-switch-ic');
  if (name) name.textContent = view.dataset.name || id;
  if (icon) icon.innerHTML = _toolIcon(id);
  const stage = document.getElementById('tool-stage');
  if (stage) stage.scrollTop = 0;
  try { panelSettings.setItem(TOOL_STORAGE_KEY, id); } catch (e) { /* storage unavailable */ }
  toggleToolNav(false);
  if (id === 'sfx-align') _refreshToolDiagram();
}

// Narrow layout only: the library opens as a dropdown below the switcher.
function toggleToolNav(open) {
  const root = document.getElementById('tabp-tools');
  const button = document.getElementById('tool-switch');
  if (!root) return;
  const wasOpen = root.classList.contains('nav-open');
  const next = typeof open === 'boolean' ? open : !wasOpen;
  if (!next && wasOpen && document.getElementById('tool-nav')?.contains(document.activeElement)) {
    button?.focus({preventScroll: true});
  }
  root.classList.toggle('nav-open', next);
  if (button) button.setAttribute('aria-expanded', String(next));
}

function filterTools(query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const views = new Map(_toolViews().map(v => [v.dataset.tool, v]));
  let visible = 0;
  document.querySelectorAll('#tool-nav-list .tw-group').forEach(group => {
    let shown = 0;
    group.querySelectorAll('.tw-item').forEach(item => {
      const view = views.get(item.dataset.tool);
      const text = [view.dataset.name, view.dataset.desc, view.dataset.keywords, item.dataset.tool].join(' ').toLowerCase();
      const match = words.every(word => text.includes(word));
      item.hidden = !match;
      if (match) ++shown;
    });
    group.hidden = shown === 0;
    group.querySelector('.tw-group-count').textContent = shown;
    setToolGroupExpanded(group, words.length > 0 || !collapsedToolGroups.has(group.dataset.cat));
    visible += shown;
  });
  const empty = document.getElementById('tool-nav-empty');
  if (empty) empty.hidden = visible !== 0;
}

function toolSearchKey(event) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  const first = document.querySelector('#tool-nav-list .tw-group:not([hidden]) .tw-group-items:not([hidden]) .tw-item:not([hidden])');
  if (first) selectTool(first.dataset.tool);
}

// Called by switchTab when the tools tab becomes visible.
function onToolsTabShow() {
  if (activeToolId === 'sfx-align') _refreshToolDiagram();
}

// ── Sound effect alignment: selection preview ─────────────────────────────────
// Reads the cached project snapshot only; previewAlignSelection() refreshes it.
function _refreshToolDiagram() {
  const countEl = document.getElementById('tc2-align-count');
  if (!_lastProjectSnap || !_lastProjectSnap.tracks) {
    return;
  }
  const chargeKws = (document.getElementById('tc2-charge-kw')?.value || '')
    .split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
  const hitKws = (document.getElementById('tc2-hit-kw')?.value || '')
    .split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
  const sr = _lastProjectSnap.sampleRate || 48000;
  const chargeEvs = [], hitEvs = [];
  for (const track of (_lastProjectSnap.tracks || [])) {
    for (const ev of (track.events || [])) {
      if (!ev.selected) continue;
      const name = (ev.name || '').toLowerCase();
      if (chargeKws.some(kw => name.includes(kw)))
        chargeEvs.push({ name: ev.name, lenSec: ev.length / sr });
      else if (hitKws.some(kw => name.includes(kw)))
        hitEvs.push({ name: ev.name });
    }
  }
  _updateAlignDiagram(chargeEvs, hitEvs);
  if (countEl) countEl.textContent = '上次读取的选择：蓄力 ' + chargeEvs.length + ' 个 · 命中 ' + hitEvs.length + ' 个';
}

async function previewAlignSelection() {
  const button = document.getElementById('tc2-align-preview');
  const countEl = document.getElementById('tc2-align-count');
  if (button) button.disabled = true;
  if (countEl) countEl.textContent = '正在读取工程状态…';
  // Read through the project layer so this answer and the panel's own reads stay in order.
  const snap = await VenusProject.refresh().catch(error => ({success:false, error:error.message}));
  if (button) button.disabled = false;
  if (!snap || !snap.success) {
    if (countEl) countEl.textContent = snap?.error || '读取工程状态失败，请确认工程已打开后重试';
    return;
  }
  _refreshToolDiagram();
  // Same read-only cursor query the tool performs when it runs.
  const play = await callIPC('Get Play State', {}, 5000);
  const cursor = document.getElementById('tc2-cursor');
  if (cursor && play && play.success) cursor.setAttribute('data-time', fmtPos(play.position));
}

function _updateAlignDiagram(chargeEvs, hitEvs) {
  const prePill = document.getElementById('tc2-pre-pill');
  const hitPill = document.getElementById('tc2-hit-pill');
  if (!prePill || !hitPill) return;
  if (chargeEvs.length > 0) {
    const ev = chargeEvs[0];
    const maxLen = Math.max(...chargeEvs.map(e => e.lenSec), 1);
    const w = Math.max(35, Math.min(92, ev.lenSec / maxLen * 88));
    prePill.className = 'tc2-pill pre';
    prePill.style.width = w + '%';
    const extra = chargeEvs.length > 1 ? `<span class="tc2-more">+${chargeEvs.length-1}</span>` : '';
    prePill.innerHTML = `<span class="tc2-pname">${escHtml(ev.name)}</span><span class="tc2-dot pre"></span>${extra}`;
  } else {
    prePill.className = 'tc2-pill none'; prePill.style.width = '';
    prePill.innerHTML = '<span class="tc2-pname">无蓄力事件</span>';
  }
  if (hitEvs.length > 0) {
    const ev = hitEvs[0];
    hitPill.className = 'tc2-pill hit'; hitPill.style.width = '55%';
    const extra = hitEvs.length > 1 ? `<span class="tc2-more">+${hitEvs.length-1}</span>` : '';
    hitPill.innerHTML = `<span class="tc2-dot hit"></span><span class="tc2-pname">${escHtml(ev.name)}</span>${extra}`;
  } else {
    hitPill.className = 'tc2-pill none'; hitPill.style.width = '';
    hitPill.innerHTML = '<span class="tc2-pname">无命中事件</span>';
  }
}

initToolWorkspace();
