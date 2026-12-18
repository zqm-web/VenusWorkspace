"use strict";

const $ = id => document.getElementById(id);
const engine = window.VenusHarken;

let hostState = null;
let rcState = null;
let busy = false;
let pollTimer = null, reading = false;
let cfgTimer = null;
let pendingCfg = {};

function showBanner(msg, isError = false) {
  const el = $("rc-banner");
  if (!msg) {
    el.hidden = true;
    el.textContent = "";
    el.classList.remove("error");
    return;
  }
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle("error", Boolean(isError));
}

async function callRC(op, args = {}) {
  if (!engine?.randomContainer) throw Error("请刷新工作台以加载随机容器连接。");
  return engine.randomContainer(op, args);
}

function fmtMs(ms) {
  if (!Number.isFinite(ms)) return "—";
  return ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : Math.round(ms) + " ms";
}

function fmtDb(v) {
  return (v >= 0 ? "+" : "") + Number(v).toFixed(1) + " dB";
}

function fmtCents(v) {
  const n = Math.round(Number(v));
  return (n >= 0 ? "+" : "") + n + "¢";
}

function transitionDiagram(mode) {
  const svgOpen = '<svg viewBox="0 0 320 42" preserveAspectRatio="none">';
  const baseLine = '<line x1="8" y1="36" x2="312" y2="36" stroke="#2c3a3e" stroke-width="1"/>';
  if (mode === "sample_accurate") {
    return svgOpen + baseLine +
      '<rect x="14" y="10" width="136" height="24" rx="3" fill="#214639" stroke="#8fd9ad" stroke-width="1.3"/>' +
      '<rect x="150" y="10" width="150" height="24" rx="3" fill="#213d46" stroke="#7ec8e3" stroke-width="1.3"/>' +
      '<line x1="150" y1="5" x2="150" y2="38" stroke="#f0c674" stroke-width="1.5" stroke-dasharray="3 2"/>' +
      '<text x="82" y="25" fill="#c7f5d9" font-size="10" text-anchor="middle" font-family="Consolas,monospace">Sound A</text>' +
      '<text x="225" y="25" fill="#cbeeff" font-size="10" text-anchor="middle" font-family="Consolas,monospace">Sound B (0ms)</text></svg>';
  }
  if (mode === "crossfade_amp") {
    return svgOpen + baseLine +
      '<path d="M14 35 L14 10 L120 10 C155 10 165 35 200 35" fill="rgba(143,217,173,0.18)" stroke="#8fd9ad" stroke-width="1.8"/>' +
      '<path d="M120 35 C155 35 165 10 200 10 L306 10 L306 35" fill="rgba(126,200,227,0.16)" stroke="#7ec8e3" stroke-width="1.8"/>' +
      '<text x="160" y="9" fill="#f0c674" font-size="9.5" text-anchor="middle" font-family="Consolas,monospace">S-Curve · gA + gB = 1</text></svg>';
  }
  if (mode === "crossfade_power") {
    return svgOpen + baseLine +
      '<path d="M14 35 L14 10 L118 10 Q176 11 202 35" fill="rgba(143,217,173,0.18)" stroke="#8fd9ad" stroke-width="1.8"/>' +
      '<path d="M118 35 Q144 11 202 10 L306 10 L306 35" fill="rgba(126,200,227,0.16)" stroke="#7ec8e3" stroke-width="1.8"/>' +
      '<text x="160" y="9" fill="#f0c674" font-size="9.5" text-anchor="middle" font-family="Consolas,monospace">Equal Power · gA² + gB² = 1</text></svg>';
  }
  if (mode === "delay") {
    return svgOpen + baseLine +
      '<rect x="14" y="11" width="106" height="23" rx="3" fill="#214639" stroke="#8fd9ad" stroke-width="1.3"/>' +
      '<line x1="126" y1="22" x2="188" y2="22" stroke="#f0c674" stroke-width="1.5" stroke-dasharray="4 3"/>' +
      '<rect x="194" y="11" width="112" height="23" rx="3" fill="#213d46" stroke="#7ec8e3" stroke-width="1.3"/>' +
      '<text x="157" y="17" fill="#f0c674" font-size="9.5" text-anchor="middle" font-family="Consolas,monospace">Delay</text></svg>';
  }
  if (mode === "trigger_rate") {
    return svgOpen + baseLine +
      '<rect x="14" y="8" width="136" height="10" rx="2" fill="#214639" stroke="#8fd9ad" stroke-width="1.2"/>' +
      '<rect x="68" y="17" width="142" height="10" rx="2" fill="#213d46" stroke="#7ec8e3" stroke-width="1.2"/>' +
      '<rect x="122" y="26" width="146" height="10" rx="2" fill="#3a3320" stroke="#f0c674" stroke-width="1.2"/>' +
      '<text x="275" y="16" fill="#9eb0b0" font-size="9.5" text-anchor="middle" font-family="Consolas,monospace">并发重叠</text></svg>';
  }
  return svgOpen + baseLine +
    '<rect x="14" y="11" width="134" height="23" rx="3" fill="#214639" stroke="#8fd9ad" stroke-width="1.3"/>' +
    '<rect x="156" y="11" width="146" height="23" rx="3" fill="#213d46" stroke="#7ec8e3" stroke-width="1.3"/>' +
    '<text x="81" y="25" fill="#c7f5d9" font-size="10" text-anchor="middle" font-family="Consolas,monospace">Sound A</text>' +
    '<text x="229" y="25" fill="#cbeeff" font-size="10" text-anchor="middle" font-family="Consolas,monospace">Next</text></svg>';
}

function updateBadge() {
  const badge = $("rc-badge");
  badge.className = "badge";
  if (!hostState) {
    badge.textContent = "等待工作台连接";
    return;
  }
  if (rcState?.lastError) {
    badge.textContent = "播放异常";
    badge.classList.add("err");
    return;
  }
  const activeCount = rcState?.activeVoices?.length || 0;
  if (rcState?.playing || activeCount > 0) {
    badge.textContent = rcState?.playing
      ? `Harken 播放中 · ${Math.max(1, activeCount)} 声部`
      : `试听中 · ${activeCount} 声部`;
    badge.classList.add("playing");
    return;
  }
  if (hostState.mine && hostState.active) {
    badge.textContent = `Harken ${hostState.active.version} 已接入`;
    badge.classList.add("on");
  } else {
    badge.textContent = "点击播放自动接入 Harken";
  }
}

function renderPool() {
  const list = $("pool-list");
  const empty = $("pool-empty");
  const items = rcState?.items || [];
  const activeIds = new Set((rcState?.activeVoices || []).map(v => v.itemId));
  const avoidIds = new Set(rcState?.stats?.avoidQueue || []);

  const enabledItems = items.filter(i => i.enabled && i.weight > 0);
  const totalWeight = enabledItems.reduce((acc, i) => acc + i.weight, 0);

  $("pool-meta").textContent = items.length
    ? `共 ${items.length} 条 · 已启用 ${enabledItems.length} 条 · 总权重 ${totalWeight.toFixed(0)}`
    : "尚未导入音源";

  $("btn-enable-all").hidden = !items.length;
  $("btn-equal-weight").hidden = items.length < 2;
  $("btn-clear").hidden = !items.length;
  empty.hidden = items.length > 0;

  // Reuse existing DOM rows when item IDs haven't changed so weight sliders stay smooth during drag.
  const existingKeys = Array.from(list.children).map(el => el.dataset.id).join("|");
  const nextKeys = items.map(i => i.id).join("|");
  if (existingKeys !== nextKeys) {
    list.replaceChildren();
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "item-row";
      row.dataset.id = item.id;
      row.setAttribute("role", "listitem");

      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.className = "item-enable";
      chk.title = "启用 / 禁用该音源";
      chk.onchange = () => updateItem(item.id, { enabled: chk.checked });

      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "item-play";
      playBtn.textContent = "▶";
      playBtn.title = "通过 Harken 引擎单条试听";
      playBtn.onclick = () => previewItem(item.id);

      const meta = document.createElement("div");
      meta.className = "item-meta";
      const nameEl = document.createElement("div");
      nameEl.className = "item-name";
      const subEl = document.createElement("div");
      subEl.className = "item-sub";
      meta.append(nameEl, subEl);

      const wave = document.createElement("div");
      wave.className = "wave-bars";
      const peaks = item.peaks?.length ? item.peaks : Array(48).fill(200);
      const step = Math.max(1, Math.floor(peaks.length / 40));
      for (let k = 0; k < peaks.length; k += step) {
        const bar = document.createElement("i");
        bar.style.height = Math.max(12, Math.round((peaks[k] / 1000) * 100)) + "%";
        wave.append(bar);
      }

      const wCtl = document.createElement("div");
      wCtl.className = "weight-ctl";
      const wRange = document.createElement("input");
      wRange.type = "range";
      wRange.min = "0"; wRange.max = "100"; wRange.step = "1";
      wRange.className = "weight-range";
      const wNum = document.createElement("input");
      wNum.type = "number";
      wNum.min = "0"; wNum.max = "100"; wNum.step = "1";
      wNum.className = "weight-num";
      const prob = document.createElement("span");
      prob.className = "prob-tag";

      wRange.oninput = () => { wNum.value = wRange.value; updateItem(item.id, { weight: Number(wRange.value) }); };
      wNum.onchange = () => { const v = Math.max(0, Math.min(100, Number(wNum.value) || 0)); wRange.value = v; wNum.value = v; updateItem(item.id, { weight: v }); };
      wCtl.append(wRange, wNum, prob);

      const cnt = document.createElement("span");
      cnt.className = "count-pill";
      cnt.title = "本轮触发次数";

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "item-del";
      delBtn.textContent = "×";
      delBtn.title = "移出容器";
      delBtn.onclick = () => removeItem(item.id);

      row.append(chk, playBtn, meta, wave, wCtl, cnt, delBtn);
      list.append(row);
    }
  }

  for (const item of items) {
    const row = list.querySelector(`.item-row[data-id="${CSS.escape(item.id)}"]`);
    if (!row) continue;
    row.classList.toggle("disabled", !item.enabled || item.weight <= 0);
    row.classList.toggle("active", activeIds.has(item.id));
    row.classList.toggle("avoid", avoidIds.has(item.id) && !activeIds.has(item.id));

    row.querySelector(".item-enable").checked = Boolean(item.enabled);
    row.querySelector(".item-name").textContent = item.name;
    const chLabel = item.channels === 2 ? "立体声" : "单声道";
    const track = item.origin?.trackName ? `${item.origin.trackName} · ` : "";
    row.querySelector(".item-sub").textContent = `${track}${fmtMs(item.durationMs)} · ${chLabel}`;

    const wRange = row.querySelector(".weight-range");
    const wNum = row.querySelector(".weight-num");
    if (document.activeElement !== wRange) wRange.value = String(item.weight);
    if (document.activeElement !== wNum) wNum.value = String(item.weight);
    const pct = (item.enabled && totalWeight > 0) ? Math.round((item.weight / totalWeight) * 100) : 0;
    row.querySelector(".prob-tag").textContent = pct + "%";
    row.querySelector(".count-pill").textContent = "×" + (item.playCount || 0);
  }
}

function renderHistory() {
  const box = $("history-list");
  const hist = (rcState?.history || []).slice().reverse();
  if (!hist.length) {
    const empty = document.createElement("div");
    empty.className = "mono-dim hist-empty";
    empty.textContent = "暂无触发记录";
    box.replaceChildren(empty);
    return;
  }
  const modeNames = {
    step: "Step", solo: "Solo", disabled: "顺播", sample_accurate: "SampleAcc",
    crossfade_amp: "Xfade Amp", crossfade_power: "Xfade Pwr", delay: "Delay", trigger_rate: "TrigRate"
  };
  box.replaceChildren();
  for (const h of hist.slice(0, 12)) {
    const row = document.createElement("div");
    row.className = "hist-row";
    const left = document.createElement("span");
    left.className = "hist-name";
    left.textContent = `#${h.seq}  ${h.name}`;
    const right = document.createElement("span");
    right.className = "hist-vals";
    right.textContent = `${fmtDb(h.volumeDb)} · ${fmtCents(h.pitchCents)} · ${modeNames[h.mode] || h.mode}`;
    row.append(left, right);
    box.append(row);
  }
}

function setInputValue(id, val) {
  const el = $(id);
  if (!el || document.activeElement === el) return;
  el.value = String(val);
}

function renderInspector() {
  const cfg = rcState?.config;
  if (!cfg) return;

  for (const btn of document.querySelectorAll("[data-cfg]")) {
    const key = btn.dataset.cfg;
    btn.classList.toggle("active", cfg[key] === btn.dataset.val);
  }

  const isContinuous = cfg.playMode === "continuous";
  const isShuffle = cfg.randomType === "shuffle";
  const hasEnabled = (rcState?.stats?.enabledItems || 0) > 0;

  $("btn-play").textContent = isContinuous ? (rcState.playing ? "↻ 重新播放" : "▶ 播放容器") : "▶ 触发一次";
  $("btn-play").disabled = busy || !hostState || !hasEnabled;
  $("btn-stop").disabled = busy || !hostState || (!rcState.playing && !(rcState.activeVoices?.length));

  setInputValue("cfg-avoid", cfg.avoidRepeating);
  $("cfg-reset-playlist").checked = Boolean(cfg.resetPlaylistAtEachPlay);
  $("wrap-reset-playlist").hidden = !isShuffle;

  $("loop-block").hidden = !isContinuous;
  $("cfg-loop-enabled").checked = Boolean(cfg.loopEnabled);
  $("wrap-loop-infinite").hidden = !cfg.loopEnabled;
  $("cfg-loop-infinite").checked = Boolean(cfg.loopInfinite);
  $("loop-count-row").hidden = !cfg.loopEnabled || cfg.loopInfinite;
  setInputValue("cfg-loop-count", cfg.loopCount);
  setInputValue("cfg-loop-min", cfg.loopCountMin);
  setInputValue("cfg-loop-max", cfg.loopCountMax);

  $("transition-card").classList.toggle("muted-card", !isContinuous);
  $("trans-note").textContent = isContinuous ? "Continuous 生效" : "切到 Continuous 后生效";
  $("trans-diagram").innerHTML = transitionDiagram(cfg.transitionMode);

  const needsTime = ["crossfade_amp", "crossfade_power", "delay", "trigger_rate"].includes(cfg.transitionMode);
  $("trans-time-block").hidden = !needsTime;
  const labelMap = {
    crossfade_amp: "淡入淡出时长（Crossfade Amp）",
    crossfade_power: "淡入淡出时长（Crossfade Power）",
    delay: "结束延迟时长（Delay）",
    trigger_rate: "触发间隔周期（Trigger Rate）"
  };
  $("trans-dur-label").textContent = labelMap[cfg.transitionMode] || "时长";
  $("trans-dur-readout").textContent = fmtMs(cfg.transitionDurationMs);
  setInputValue("cfg-trans-dur", cfg.transitionDurationMs);
  setInputValue("cfg-trans-dur-range", Math.min(5000, cfg.transitionDurationMs));
  setInputValue("cfg-trans-min", cfg.transitionModMinMs);
  setInputValue("cfg-trans-max", cfg.transitionModMaxMs);

  // Volume & Pitch Randomizer
  setInputValue("cfg-vol", cfg.volumeDb);
  setInputValue("cfg-vol-range", cfg.volumeDb);
  $("cfg-vol-rand").checked = Boolean(cfg.volumeRandomEnabled);
  $("vol-rand-row").hidden = !cfg.volumeRandomEnabled;
  setInputValue("cfg-vol-min", cfg.volumeMinDb);
  setInputValue("cfg-vol-max", cfg.volumeMaxDb);

  setInputValue("cfg-pitch", cfg.pitchCents);
  setInputValue("cfg-pitch-range", cfg.pitchCents);
  $("cfg-pitch-rand").checked = Boolean(cfg.pitchRandomEnabled);
  $("pitch-rand-row").hidden = !cfg.pitchRandomEnabled;
  setInputValue("cfg-pitch-min", cfg.pitchMinCents);
  setInputValue("cfg-pitch-max", cfg.pitchMaxCents);

  if (cfg.pitchRandomEnabled) {
    const rMin = Math.pow(2, (cfg.pitchCents + cfg.pitchMinCents) / 1200).toFixed(2);
    const rMax = Math.pow(2, (cfg.pitchCents + cfg.pitchMaxCents) / 1200).toFixed(2);
    $("pitch-ratio-hint").textContent = `${rMin}× ~ ${rMax}×`;
  } else {
    $("pitch-ratio-hint").textContent = Math.pow(2, cfg.pitchCents / 1200).toFixed(2) + "×";
  }
}

function renderAll() {
  updateBadge();
  renderPool();
  renderHistory();
  renderInspector();
  ensurePolling();
}

function ensurePolling() {
  const shouldPoll = engine?.visible !== false && Boolean(rcState && (rcState.playing || (rcState.activeVoices && rcState.activeVoices.length > 0)));
  if (shouldPoll && !pollTimer) {
    pollTimer = setInterval(async () => {
      if (!document.hidden && !busy) refreshState();
    }, 120);
  } else if (!shouldPoll && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function pushConfig(patch, dragging = false) {
  if (rcState?.config) Object.assign(rcState.config, patch);
  renderInspector();
  Object.assign(pendingCfg, patch);
  clearTimeout(cfgTimer);
  if (dragging) cfgTimer = setTimeout(flushConfig, 60);
  else flushConfig();
}

async function flushConfig() {
  clearTimeout(cfgTimer);
  const send = pendingCfg;
  pendingCfg = {};
  if (!Object.keys(send).length) return;
  try {
    rcState = await callRC("updateConfig", {config:send});
    renderAll();
  } catch (err) {
    showBanner(err.message, true);
  }
}

async function updateItem(id, patch) {
  try {
    rcState = await callRC("updateItem", { id, patch });
    renderAll();
  } catch (err) {
    showBanner(err.message, true);
  }
}

async function removeItem(id) {
  try {
    rcState = await callRC("removeItem", { id });
    renderAll();
  } catch (err) {
    showBanner(err.message, true);
  }
}

async function previewItem(id) {
  try {
    showBanner("");
    rcState = await callRC("previewItem", { id });
    renderAll();
  } catch (err) {
    showBanner(err.message, true);
  }
}

async function runBusy(label, fn) {
  if (busy) return;
  busy = true;
  if (label) showBanner(label);
  renderInspector();
  try {
    await fn();
  } catch (err) {
    showBanner(err.message, true);
  } finally {
    busy = false;
    renderAll();
  }
}

// Wire controls
$("btn-play").onclick = () => runBusy("", async () => {
  showBanner("");
  rcState = await callRC("play");
});

$("btn-stop").onclick = () => runBusy("", async () => {
  rcState = await callRC("stop", { fadeMs: 20 });
});

$("btn-reset").onclick = () => runBusy("", async () => {
  rcState = await callRC("resetHistory");
  showBanner(rcState.statusNote || "已重置随机历史。");
});

$("btn-import-replace").onclick = () => runBusy("正在从 Nuendo 读取选中音频裁剪段…", async () => {
  const res = await callRC("importNuendo", { mode: "replace" });
  rcState = res.snapshot;
  showBanner(rcState.statusNote || `已导入 ${res.imported} 条音频。`);
});

$("btn-import-append").onclick = () => runBusy("正在追加 Nuendo 选中音频裁剪段…", async () => {
  const res = await callRC("importNuendo", { mode: "append" });
  rcState = res.snapshot;
  showBanner(rcState.statusNote || `已追加 ${res.imported} 条音频。`);
});

$("btn-import-files").onclick = () => runBusy("等待选择本地音频文件…", async () => {
  const res = await callRC("importFiles", { mode: "append" });
  rcState = res.snapshot;
  showBanner(res.imported ? (rcState.statusNote || `已导入 ${res.imported} 个文件。`) : "");
});

$("btn-enable-all").onclick = () => runBusy("", async () => {
  for (const item of (rcState?.items || [])) {
    if (!item.enabled) rcState = await callRC("updateItem", { id: item.id, patch: { enabled: true } });
  }
});

$("btn-equal-weight").onclick = () => runBusy("", async () => {
  for (const item of (rcState?.items || [])) {
    rcState = await callRC("updateItem", { id: item.id, patch: { weight: 50 } });
  }
});

$("btn-clear").onclick = () => runBusy("", async () => {
  rcState = await callRC("clearItems");
  showBanner("已清空容器音源。");
});

for (const btn of document.querySelectorAll("[data-cfg]")) {
  btn.onclick = () => pushConfig({ [btn.dataset.cfg]: btn.dataset.val });
}

function bindNumber(id, key) {
  $(id).onchange = () => pushConfig({ [key]: Number($(id).value) });
}
function bindCheck(id, key) {
  $(id).onchange = () => pushConfig({ [key]: $(id).checked });
}

bindNumber("cfg-avoid", "avoidRepeating");
bindCheck("cfg-reset-playlist", "resetPlaylistAtEachPlay");
bindCheck("cfg-loop-enabled", "loopEnabled");
bindCheck("cfg-loop-infinite", "loopInfinite");
bindNumber("cfg-loop-count", "loopCount");
bindNumber("cfg-loop-min", "loopCountMin");
bindNumber("cfg-loop-max", "loopCountMax");

$("cfg-trans-dur-range").oninput = () => {
  const v = Number($("cfg-trans-dur-range").value);
  $("cfg-trans-dur").value = String(v);
  pushConfig({ transitionDurationMs: v }, true);
};
$("cfg-trans-dur").onchange = () => {
  const v = Number($("cfg-trans-dur").value);
  $("cfg-trans-dur-range").value = String(Math.min(5000, Math.max(15, v)));
  pushConfig({ transitionDurationMs: v });
};
bindNumber("cfg-trans-min", "transitionModMinMs");
bindNumber("cfg-trans-max", "transitionModMaxMs");

$("cfg-vol-range").oninput = () => {
  const v = Number($("cfg-vol-range").value);
  $("cfg-vol").value = String(v);
  pushConfig({ volumeDb: v }, true);
};
$("cfg-vol").onchange = () => {
  const v = Number($("cfg-vol").value);
  $("cfg-vol-range").value = String(v);
  pushConfig({ volumeDb: v });
};
bindCheck("cfg-vol-rand", "volumeRandomEnabled");
bindNumber("cfg-vol-min", "volumeMinDb");
bindNumber("cfg-vol-max", "volumeMaxDb");

$("cfg-pitch-range").oninput = () => {
  const v = Number($("cfg-pitch-range").value);
  $("cfg-pitch").value = String(v);
  pushConfig({ pitchCents: v }, true);
};
$("cfg-pitch").onchange = () => {
  const v = Number($("cfg-pitch").value);
  $("cfg-pitch-range").value = String(v);
  pushConfig({ pitchCents: v });
};
bindCheck("cfg-pitch-rand", "pitchRandomEnabled");
bindNumber("cfg-pitch-min", "pitchMinCents");
bindNumber("cfg-pitch-max", "pitchMaxCents");

for (const id of ["cfg-trans-dur-range", "cfg-vol-range", "cfg-pitch-range"]) {
  $(id).onchange = flushConfig;
}

// Spacebar shortcut for fast sound-design auditioning
window.addEventListener("keydown", event => {
  if (event.code !== "Space" || event.repeat) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
  event.preventDefault();
  if (rcState?.playing) $("btn-stop").click();
  else $("btn-play").click();
});

async function refreshState() {
  if (reading || engine?.visible === false || Object.keys(pendingCfg).length) return;
  reading = true;
  try {
    rcState = await callRC("status");
    if (rcState.lastError) showBanner(rcState.lastError, true);
    renderAll();
  } catch (err) {
    showBanner(err.message, true);
  } finally { reading = false; }
}

if (engine) {
  let loaded = false;
  const unsub = engine.subscribe((next, error, action) => {
    hostState = next;
    if (error) showBanner(error, true);
    else if (next && !loaded) {
      loaded = true;
      refreshState();
    } else if (engine.visible && action === 'status' && !pollTimer && !busy) {
      refreshState();
    }
    updateBadge();
    renderInspector();
  });
  window.addEventListener("workspace-tool-visibility", () => { ensurePolling(); if (engine.visible) refreshState(); });
  window.addEventListener("pagehide", () => {
    unsub();
    if (pollTimer) clearInterval(pollTimer);
  }, { once: true });
} else {
  showBanner("请从 VenusSound 工作台打开随机容器播放器。", true);
}
