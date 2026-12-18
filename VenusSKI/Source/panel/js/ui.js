// ── Tab switching ─────────────────────────────────────────────────────────────
let activeTabName = 'tools';
function switchTab(name) {
  activeTabName = name;
  ['tools','agent','venus','nuendo','ple'].forEach(t => {
    const btn = document.getElementById('tbn-' + t);
    if (btn) btn.classList.toggle('on', t === name);
  });
  document.querySelectorAll('.tabp').forEach(p => p.classList.remove('on'));
  if (name === 'venus' || name === 'nuendo') {
    const cap = document.getElementById('tabp-cap');
    if (cap) cap.classList.add('on');
    setMode(name);
  } else {
    const p = document.getElementById('tabp-' + name);
    if (p) p.classList.add('on');
    if (name === 'settings') openSettingsPanel();
    if (name === 'ple' && typeof pleOnTabShow === 'function') pleOnTabShow();
    if (name === 'tools' && typeof onToolsTabShow === 'function') onToolsTabShow();
  }
}

// ── Mode toggle ───────────────────────────────────────────────────────────────
function setMode(mode) {
  activeMode = mode;
  const legend = document.getElementById('stab-legend');
  if (legend) legend.style.display = mode === 'venus' ? '' : 'none';
  const inp = document.getElementById('search-inp');
  if (inp) inp.placeholder = mode === 'venus' ? '搜索能力名称或描述...' : '搜索 Nuendo 指令...';
  if (mode === 'venus') {
    buildCatChips();
    buildCapList();
  } else {
    if (nuendoCmds === null && !nuendoCmdsLoading) {
      loadNuendoCmds();
    } else {
      buildNuendoCatChips();
      renderNuendoCmds();
    }
  }
}

// ── Top-edge resize overlay ───────────────────────────────────────────────────
// WebView2 HWND covers the client area, so parent WM_NCHITTEST HTTOP is never
// triggered. We detect the gesture in JS and ask C++ to post WM_NCLBUTTONDOWN.
function initTopResizeOverlay(ov) {
  if (!ov || !panelBridge) return;
  ov.addEventListener('mousemove', e => {
    const W = window.innerWidth;
    if (e.clientX < 12) ov.style.cursor = 'nw-resize';
    else if (e.clientX > W - 12) ov.style.cursor = 'ne-resize';
    else ov.style.cursor = 'n-resize';
  });
  ov.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const W = window.innerWidth;
    let edge = 'resize-n';
    if (e.clientX < 12) edge = 'resize-nw';
    else if (e.clientX > W - 12) edge = 'resize-ne';
    panelBridge.postMessage(JSON.stringify({ type: edge }));
  });
}
initTopResizeOverlay(document.getElementById('resize-top-overlay'));

// ── Titlebar / window controls ────────────────────────────────────────────────
function initTitlebarDrag(tb) {
  if (!tb || !panelBridge) return;
  tb.addEventListener('mousedown', e => {
    // Only drag on left button, not on control buttons
    if (e.button !== 0) return;
    if (e.target.closest('.tb-btn') || e.target.classList.contains('tb-btn')) return;
    panelBridge.postMessage(JSON.stringify({ type: 'drag-start' }));
  });
}
initTitlebarDrag(document.getElementById('titlebar'));

let topmostOn = false;
function toggleTopmost() {
  topmostOn = !topmostOn;
  panelSettings.setItem('venus_topmost', topmostOn ? '1' : '0');
  const btn = document.getElementById('tb-pin');
  if (btn) btn.classList.toggle('pinned', topmostOn);
  if (panelBridge)
    panelBridge.postMessage(JSON.stringify({ type: 'topmost', value: String(topmostOn) }));
}
// Restore topmost pin state on page load
function restoreTopmost(btn) {
  if (!btn) return;
  if (panelSettings.getItem('venus_topmost') !== '1') return;
  topmostOn = true;
  btn.classList.add('pinned');
  if (panelBridge)
    panelBridge.postMessage(JSON.stringify({ type: 'topmost', value: 'true' }));
}
restoreTopmost(document.getElementById('tb-pin'));

function wndClose() {
  if (panelBridge)
    panelBridge.postMessage(JSON.stringify({ type: 'wnd-close' }));
}

function wndMinimize() {
  if (panelBridge)
    panelBridge.postMessage(JSON.stringify({ type: 'wnd-minimize' }));
}

// ── Window transparency (LWA_ALPHA via C++ bridge) ───────────────────────────
function applyBoost(pct) {
  const brCoeff  = parseFloat(document.getElementById('boost-br')?.value  || 90)  / 100;
  const ctCoeff  = parseFloat(document.getElementById('boost-ct')?.value  || 35)  / 100;
  const satCoeff = parseFloat(document.getElementById('boost-sat')?.value || 100) / 100;
  if (pct > 2 && (brCoeff > 0 || ctCoeff > 0)) {
    const br   = (1 + pct / 100 * brCoeff).toFixed(3);
    const cont = (1 + pct / 100 * ctCoeff).toFixed(3);
    const sat  = satCoeff.toFixed(3);
    document.documentElement.style.setProperty('--venus-boost', `brightness(${br}) contrast(${cont}) saturate(${sat})`);
    // Inverse: child applies this first, parent boost cancels it → net-neutral for colored elements
    const invBr   = (1 / parseFloat(br)).toFixed(3);
    const invCont = (1 / parseFloat(cont)).toFixed(3);
    const invSat  = (1 / parseFloat(sat)).toFixed(3);
    document.documentElement.style.setProperty('--venus-anti-boost', `brightness(${invBr}) contrast(${invCont}) saturate(${invSat})`);
  } else {
    document.documentElement.style.removeProperty('--venus-boost');
    document.documentElement.style.removeProperty('--venus-anti-boost');
  }
}

function onBoostChange() {
  const br  = parseFloat(document.getElementById('boost-br').value)  / 100;
  const ct  = parseFloat(document.getElementById('boost-ct').value)  / 100;
  const sat = parseFloat(document.getElementById('boost-sat').value) / 100;
  const brLbl  = document.getElementById('boost-br-val');
  const ctLbl  = document.getElementById('boost-ct-val');
  const satLbl = document.getElementById('boost-sat-val');
  if (brLbl)  brLbl.textContent  = br.toFixed(2);
  if (ctLbl)  ctLbl.textContent  = ct.toFixed(2);
  if (satLbl) satLbl.textContent = sat.toFixed(2);
  panelSettings.setItem('venus_boost_br',  document.getElementById('boost-br').value);
  panelSettings.setItem('venus_boost_ct',  document.getElementById('boost-ct').value);
  panelSettings.setItem('venus_boost_sat', document.getElementById('boost-sat').value);
  const pct = parseFloat(document.getElementById('opacity-slider')?.value || 0);
  applyBoost(pct);
}

// ── Visual presets ────────────────────────────────────────────────────────────
const PRESETS = {
  // opacity(%), blur(px), bgAlpha(%), br(0-500), ct(0-300), sat(50-300), shadow(0-10), border(0-100)
  default:  { opacity:0,  blur:0,  bgAlpha:100, br:90,  ct:35,  sat:100, shadow:0,   border:0  },
  light:    { opacity:22, blur:4,  bgAlpha:100, br:160, ct:75,  sat:120, shadow:0,   border:18 },
  frosted:  { opacity:42, blur:9,  bgAlpha:62,  br:220, ct:125, sat:155, shadow:3,   border:42 },
  deep:     { opacity:65, blur:14, bgAlpha:35,  br:330, ct:185, sat:185, shadow:6,   border:72 },
  night:    { opacity:0,  blur:0,  bgAlpha:100, br:280, ct:200, sat:80,  shadow:4,   border:0  },
};

function _setPresetActive(name) {
  ['default','light','frosted','deep','night'].forEach(n => {
    const el = document.getElementById('preset-btn-' + n);
    if (!el) return;
    el.style.background    = n === name ? '#1a3a6a'  : '';
    el.style.borderColor   = n === name ? '#3a7adf'  : '';
    el.style.color         = n === name ? '#7ac8ff'  : '';
  });
  if (name) panelSettings.setItem('venus_preset', name);
  else      panelSettings.removeItem('venus_preset');
}

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('opacity-slider',     p.opacity);
  set('blur-slider',        p.blur);
  set('bg-alpha-slider',    p.bgAlpha);
  set('boost-br',           p.br);
  set('boost-ct',           p.ct);
  set('boost-sat',          p.sat);
  set('tshadow-slider',     p.shadow);
  set('border-glow-slider', p.border);
  // Apply all effects
  setWindowAlpha(p.opacity);
  setBlur(p.blur);
  setPanelBgAlpha(p.bgAlpha);
  onBoostChange();       // updates br/ct/sat labels + panelSettings
  setTextShadow(p.shadow);
  setBorderGlow(p.border);
  _setPresetActive(name);
}

// Deselect preset highlight when any slider is manually adjusted
function _clearPreset() { _setPresetActive(null); }

// ── New visual parameter setters ──────────────────────────────────────────────
function setBlur(v) {
  panelSettings.setItem('venus_blur', v);
  const px = parseFloat(v);
  const lbl = document.getElementById('blur-val');
  if (lbl) lbl.textContent = px < 0.5 ? '关' : px.toFixed(1) + 'px';
  if (px > 0) document.documentElement.style.setProperty('--venus-blur', px + 'px');
  else         document.documentElement.style.removeProperty('--venus-blur');
}

function setPanelBgAlpha(v) {
  panelSettings.setItem('venus_bg_alpha', v);
  const alpha = parseFloat(v) / 100;
  const lbl = document.getElementById('bg-alpha-val');
  if (lbl) lbl.textContent = Math.round(v) + '%';
  document.documentElement.style.setProperty('--venus-bg-a', alpha.toFixed(2));
}

function setTextShadow(v) {
  panelSettings.setItem('venus_tshadow', v);
  const px = parseFloat(v);
  const lbl = document.getElementById('tshadow-val');
  if (lbl) lbl.textContent = px < 0.5 ? '关' : px.toFixed(1);
  if (px > 0) {
    const s = `0 1px ${px.toFixed(1)}px rgba(0,0,0,0.95), 0 0 ${(px*0.6).toFixed(1)}px rgba(0,0,0,0.8)`;
    document.documentElement.style.setProperty('--venus-tshadow', s);
  } else {
    document.documentElement.style.removeProperty('--venus-tshadow');
  }
}

function setBorderGlow(v) {
  panelSettings.setItem('venus_border_glow', v);
  const a = parseFloat(v) / 100;
  const lbl = document.getElementById('border-glow-val');
  if (lbl) lbl.textContent = Math.round(v) + '%';
  if (a > 0) document.documentElement.style.setProperty('--venus-border-a', a.toFixed(2));
  else        document.documentElement.style.removeProperty('--venus-border-a');
}

// Restore all new visual settings on page load
function restoreVisualSettings() {
  const blur = panelSettings.getItem('venus_blur');
  if (blur) { const sl = document.getElementById('blur-slider'); if (sl) sl.value = blur; setBlur(blur); }

  const bga = panelSettings.getItem('venus_bg_alpha');
  if (bga) { const sl = document.getElementById('bg-alpha-slider'); if (sl) sl.value = bga; setPanelBgAlpha(bga); }

  const sat = panelSettings.getItem('venus_boost_sat');
  if (sat) { const sl = document.getElementById('boost-sat'); if (sl) sl.value = sat;
    const lbl = document.getElementById('boost-sat-val');
    if (lbl) lbl.textContent = (parseFloat(sat)/100).toFixed(2); }

  const ts = panelSettings.getItem('venus_tshadow');
  if (ts) { const sl = document.getElementById('tshadow-slider'); if (sl) sl.value = ts; setTextShadow(ts); }

  const bg = panelSettings.getItem('venus_border_glow');
  if (bg) { const sl = document.getElementById('border-glow-slider'); if (sl) sl.value = bg; setBorderGlow(bg); }

  // Restore preset button highlight
  const savedPreset = panelSettings.getItem('venus_preset');
  if (savedPreset) _setPresetActive(savedPreset);
}
restoreVisualSettings();
window.addEventListener('venus-settings-ready', restoreVisualSettings);

function setWindowAlpha(v) {
  const pct = parseFloat(v);
  const alpha = Math.round((1 - pct / 100) * 255);
  const clamped = Math.max(30, alpha);
  applyBoost(pct);
  const lbl = document.getElementById('opacity-val');
  if (lbl) lbl.textContent = pct < 1 ? '不透明' : Math.round(pct) + '%';
  panelSettings.setItem('venus_win_transparency', v);
  if (panelBridge)
    panelBridge.postMessage(JSON.stringify({ type: 'set-alpha', value: String(clamped) }));
}
// Restore on load
function restoreWindowAlpha() {
  const brSl = document.getElementById('boost-br');
  const ctSl = document.getElementById('boost-ct');
  if (brSl) { brSl.value = panelSettings.getItem('venus_boost_br') || '90'; }
  if (ctSl) { ctSl.value = panelSettings.getItem('venus_boost_ct') || '35'; }
  // Update labels
  const brLbl = document.getElementById('boost-br-val');
  const ctLbl = document.getElementById('boost-ct-val');
  if (brLbl && brSl) brLbl.textContent = (parseFloat(brSl.value)/100).toFixed(2);
  if (ctLbl && ctSl) ctLbl.textContent = (parseFloat(ctSl.value)/100).toFixed(2);

  const saved = parseFloat(panelSettings.getItem('venus_win_transparency') || '0');
  const sl = document.getElementById('opacity-slider');
  if (sl) sl.value = saved;
  if (sl && saved > 0) setWindowAlpha(saved);
}
restoreWindowAlpha();
window.addEventListener('venus-settings-ready', restoreWindowAlpha);

