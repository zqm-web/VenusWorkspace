"use strict";

const $ = id => document.getElementById(id);
const engine = window.VenusHarken;
const pad = $("xy-pad");
const wave = $("waveform");
const playhead = $("playhead");
const trail = $("trail");

const QUADRANTS = {
  topLeft: "左上",
  topRight: "右上",
  bottomLeft: "左下",
  bottomRight: "右下",
};
const LEGACY_METERS = [
  {key: "speed", label: "变速", unit: "倍"},
  {key: "cutoff", label: "低通截止", unit: "Hz"},
  {key: "gain", label: "增益", unit: "dB"},
];

let model = null;
let host = null;
let visible = false;
let prepared = false;
let preparing = false;
let gesture = null;
let hasVoices = false;
let position = {x: 0.5, y: 0.5};
let velocity = 0;
let lastMoveSample = null;
let points = [];
let newestId = null;
let playback = null;
let animation = 0;

let selectedRegion = -1;
let soundingRegion = -1;
let draft = null;
let dragWave = null;

let editScope = "base";
let editing = null;
let syncTimer = 0;
let syncing = false;
let pendingSync = false;

const call = (op, args = {}) => engine.xyPerformance(op, args);
const clamp = (value, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value));

function tell(message) {
  const box = $("notice");
  box.textContent = message || "";
  box.hidden = !message;
}
function report(error) {
  tell(error?.message || String(error));
}

function canvasContext(canvas) {
  const scale = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return null;
  const width = Math.round(w * scale), height = Math.round(h * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(width / w, 0, 0, height / h, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

/* ── Waveform & Regions ───────────────────────────────────────────────────── */

function drawWave() {
  const ctx = canvasContext(wave);
  const source = model?.source;
  if (!ctx || !source) return;
  const w = wave.clientWidth, h = wave.clientHeight, peaks = source.peaks;
  ctx.strokeStyle = "rgba(70, 96, 102, 0.35)";
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  ctx.fillStyle = "#7bc4ab";
  const barStep = w / peaks.length;
  const barW = Math.max(1, barStep - 0.45);
  for (let i = 0; i < peaks.length; i++) {
    const amplitude = clamp(peaks[i]) * (h - 8);
    ctx.fillRect(i * barStep, (h - amplitude) / 2, barW, Math.max(1.2, amplitude));
  }
  regionOverlay(ctx);
}

function regionOverlay(ctx) {
  const w = wave.clientWidth, h = wave.clientHeight;
  const full = model.regions.length === 1 && model.regions[0].start === 0 && model.regions[0].end === model.source.frames;
  for (const [index, region] of model.regions.entries()) {
    const x = w * region.start / model.source.frames;
    const width = w * (region.end - region.start) / model.source.frames;
    if (!full || index === soundingRegion) {
      ctx.fillStyle = index === soundingRegion ? "rgba(122, 234, 186, 0.22)" : "rgba(128, 170, 193, 0.12)";
      ctx.fillRect(x, 0, width, h);
      ctx.fillStyle = index === selectedRegion ? "#8fd9ad" : "#8fb8c4";
      ctx.fillRect(x, 0, 1.5, h);
      ctx.fillRect(Math.max(0, x + width - 1.5), 0, 1.5, h);
    }
    if (width > 24) {
      ctx.fillStyle = index === soundingRegion ? "#d8ffee" : "#b8d6df";
      ctx.font = "600 11px Segoe UI, sans-serif";
      ctx.fillText(full ? "全片" : "R" + (index + 1), x + 5, 14);
    }
  }
  if (draft) {
    const x = w * draft.start / model.source.frames;
    const width = w * (draft.end - draft.start) / model.source.frames;
    ctx.fillStyle = "rgba(240, 198, 116, 0.18)";
    ctx.fillRect(x, 0, width, h);
    ctx.strokeStyle = "#f0c674";
    ctx.strokeRect(x + 0.5, 0.5, Math.max(0, width - 1), h - 1);
  }
}

function clearPlayback() {
  if (!playback) return;
  playback = null;
  cancelAnimationFrame(animation);
  playhead.hidden = true;
  soundingRegion = -1;
  for (const button of $("regions").children) button.classList.remove("sounding");
  drawWave();
}

function elapsedFrames(note, now) {
  return note.offset + Math.max(0, now - note.at) * note.speed * model.source.rate / 1000;
}

function animatePlayback() {
  const note = playback;
  if (!note) return;
  const offset = elapsedFrames(note, performance.now());
  const length = note.end - note.start;
  if ((!note.loop && offset >= length) || performance.now() >= (note.releaseEnd ?? Infinity)) {
    clearPlayback();
    return;
  }
  const frame = note.start + offset % length;
  playhead.hidden = false;
  playhead.style.left = (100 * frame / model.source.frames) + "%";
  animation = requestAnimationFrame(animatePlayback);
}

/* ── XY Pad Trail, Velocity & Telemetry ───────────────────────────────────── */

function drawTrail() {
  const ctx = canvasContext(trail);
  if (!ctx || points.length < 2) return;
  const w = trail.clientWidth, h = trail.clientHeight;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1], curr = points[i];
    const age = i / points.length;
    ctx.strokeStyle = `rgba(143, 217, 173, ${(0.12 + 0.72 * age).toFixed(3)})`;
    ctx.lineWidth = 1.2 + age * (1.2 + 2.4 * (curr.v || 0));
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(prev.x * w, (1 - prev.y) * h);
    ctx.lineTo(curr.x * w, (1 - curr.y) * h);
    ctx.stroke();
  }
}

function updatePointerVelocity(point) {
  const now = performance.now();
  if (!lastMoveSample) {
    lastMoveSample = {x: point.x, y: point.y, at: now};
    velocity = 0;
    return 0;
  }
  const dt = Math.max(4, now - lastMoveSample.at) / 1000;
  const dist = Math.hypot(point.x - lastMoveSample.x, point.y - lastMoveSample.y);
  const instant = clamp(dist / dt / 2.2);
  velocity = instant >= velocity ? velocity + (instant - velocity) * 0.55 : velocity * Math.exp(-dt / 0.12);
  lastMoveSample = {x: point.x, y: point.y, at: now};
  return Number(velocity.toFixed(4));
}

function showPosition(point, v = 0) {
  position = point;
  $("cursor").style.left = point.x * 100 + "%";
  $("cursor").style.top = (1 - point.y) * 100 + "%";
  points.push({x: point.x, y: point.y, v});
  if (points.length > 72) points.shift();
  drawTrail();
}

function displayValue(value, unit) {
  if (unit === "Hz") return value < 1000 ? Math.round(value) + " Hz" : (value / 1000).toFixed(2) + " kHz";
  if (unit === "倍" || unit === "×") return value.toFixed(2) + "×";
  return Number(value.toFixed(2)) + (unit ? " " + unit : "");
}

function meters(result) {
  if (result.quadrant && result.quadrant !== pad.dataset.quadrant) {
    pad.dataset.quadrant = result.quadrant;
    $("active-quadrant").value = QUADRANTS[result.quadrant] || result.quadrant;
    axisLabels(result.quadrant);
  }
  if (Number.isFinite(result.velocity)) {
    $("velocity-meter").value = Math.round(result.velocity * 100) + "%";
  }
  for (const out of $("parameter-meters").querySelectorAll("output")) {
    const value = result[out.id];
    if (Number.isFinite(value)) out.value = displayValue(value, out.dataset.unit);
  }
}

function axisLabels(quadrant) {
  const sourceCfg = editing || model;
  if (!sourceCfg) return;
  const effective = new Map((sourceCfg.bindings || []).map(row => [row.target, row.axis]));
  if (quadrant && sourceCfg.quadrants?.[quadrant]) {
    for (const row of sourceCfg.quadrants[quadrant]) effective.set(row.target, row.axis);
  }
  const catalog = model?.targets || LEGACY_METERS;
  for (const axis of ["x", "y"]) {
    const labels = catalog.filter(t => effective.get(t.key) === axis).map(t => t.label);
    const arrow = axis === "x" ? "→" : "↑";
    const text = labels.length ? `${axis.toUpperCase()} · ${labels.join(" / ")} ${arrow}` : `${axis.toUpperCase()} ${arrow}`;
    pad.querySelector(".axis." + axis).textContent = text;
  }
}

function updateQuadChips() {
  const cfg = editing || model;
  const catalog = new Map((model?.targets || []).map(t => [t.key, t]));
  for (const [qKey, qLabel] of Object.entries(QUADRANTS)) {
    const rows = cfg?.quadrants?.[qKey] || [];
    const chip = $("qchip-" + qKey);
    const dot = $("qdot-" + qKey);
    if (dot) dot.textContent = rows.length ? String(rows.length) : "";
    if (!chip) continue;
    if (!rows.length) {
      chip.textContent = qLabel;
      chip.classList.remove("customized");
    } else {
      const names = rows.slice(0, 2).map(r => {
        const label = catalog.get(r.target)?.label || r.target;
        return r.axis === "off" ? `关:${label}` : label;
      });
      chip.textContent = `${qLabel} · ${names.join("/")}${rows.length > 2 ? "+" : ""}`;
      chip.classList.add("customized");
    }
  }
  const baseCount = cfg?.bindings?.length || 0;
  $("scope-meta-base").textContent = baseCount ? `${baseCount} 项全局调制` : "无全局项";
}

/* ── Model & Connection State ─────────────────────────────────────────────── */

function renderMeterOutputs(cfg) {
  const used = activeTargets(cfg);
  const displays = $("parameter-meters");
  displays.replaceChildren();
  for (const t of model?.targets || LEGACY_METERS) {
    if (model?.targets && !used.has(t.key)) continue;
    const pill = document.createElement("span");
    pill.className = "meter-pill";
    const out = document.createElement("output");
    out.id = t.key;
    out.dataset.unit = t.unit;
    out.value = "—";
    pill.append(t.label + " ", out);
    displays.append(pill);
  }
}

function formatRelease(ms) {
  return ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : Math.round(ms) + " ms";
}

function syncReleaseInputs(ms) {
  $("release-ms").value = String(ms);
  $("release-slider").value = String(Math.min(2500, ms));
  $("release-readout").textContent = formatRelease(ms);
}

function showModel(result, reloadEditor = false) {
  const sourceChanged = !model || model.source.name !== result.source.name || model.source.frames !== result.source.frames;
  const regionsChanged = !model || JSON.stringify(model.regions) !== JSON.stringify(result.regions);
  if (sourceChanged || regionsChanged) {
    clearPlayback();
    draft = null;
    dragWave = null;
    selectedRegion = -1;
    soundingRegion = -1;
    $("last-region").value = "—";
  }
  const prevSettings = model && settingsOf(model);
  model = result;
  $("mode").value = model.mode;

  if (reloadEditor || !editing || JSON.stringify(prevSettings) !== JSON.stringify(settingsOf(result))) {
    editing = settingsOf(result);
    if (editing) syncReleaseInputs(editing.releaseMs);
    renderPresets();
    renderBindingEditor();
  } else {
    renderPresets();
    updateBudget();
  }

  const legacy = !result.targets;
  $("editor-notice").hidden = !legacy;
  $("editor-notice").textContent = legacy
    ? "当前连接的是旧版服务。请点顶部页签栏右侧「↻ 刷新工作台」切换到新版。"
    : "";

  renderMeterOutputs(editing || model);
  renderRegions();
  const chText = result.source.channels === 2 ? "立体声" : "单声道";
  $("source-name").textContent = result.source.name;
  $("duration").textContent = `${result.source.duration.toFixed(2)} s · ${chText}`;
  axisLabels(pad.dataset.quadrant);
  updateQuadChips();
  drawWave();
  controls();
}

function controls() {
  const canPlay = Boolean(host && model && !preparing);
  pad.setAttribute("aria-disabled", String(!canPlay));
  $("connect").hidden = Boolean(host?.mine && (prepared || preparing));
  $("connect").textContent = host?.mine ? "准备引擎" : "接入引擎";
  $("connect").disabled = !host || preparing;

  $("mode").disabled = !model || preparing;
  $("demo").disabled = $("import-audio").disabled = $("import-nuendo").disabled = preparing || !host;
  $("binding-editor").disabled = preparing || !model?.targets;
  if (model) updateRegionButtons();

  const badge = $("host-status");
  badge.className = "badge";
  if (preparing) {
    badge.textContent = "准备中…";
  } else if (gesture) {
    badge.textContent = "演奏中";
    badge.classList.add("playing");
  } else if (host?.mine) {
    badge.textContent = prepared ? "引擎已就绪" : "已接入引擎";
    badge.classList.add("on");
  } else if (host) {
    badge.textContent = "按下面板自动接入";
  } else {
    badge.textContent = "等待工作台连接…";
  }
}

async function prepare(op = "prepare", args = {}) {
  if (preparing) return;
  preparing = true;
  finish("cancel");
  controls();
  try {
    const next = await call(op, args);
    prepared = Boolean(host?.mine);
    showModel(next, true);
    tell("");
  } catch (error) {
    if (model) $("mode").value = model.mode;
    report(error);
  } finally {
    preparing = false;
    controls();
  }
}

function warmup() {
  if (visible && host?.mine && !prepared && !preparing) prepare("prepare", {});
}

/* ── Real-Time Gesture Loop ───────────────────────────────────────────────── */

function pointFor(event) {
  const rect = pad.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width),
    y: clamp(1 - (event.clientY - rect.top) / rect.height),
  };
}

async function moveVoice(current) {
  if (!current.started || current.sending || !current.latest || gesture !== current) return;
  current.sending = true;
  try {
    while (gesture === current && current.latest) {
      const sample = current.latest;
      current.latest = null;
      const result = await call("move", {gestureId: current.id, ...sample});
      if (playback?.id === current.id && Number.isFinite(result.speed)) {
        const now = performance.now();
        playback.offset = elapsedFrames(playback, now);
        playback.at = now;
        playback.speed = result.speed;
      }
      if (gesture === current) meters(result);
    }
  } catch (error) {
    if (gesture === current) finish("cancel");
    report(error);
  } finally {
    current.sending = false;
  }
}

function start(input, point) {
  if (gesture || pad.getAttribute("aria-disabled") === "true") return false;
  // Flush any pending parameter edits before firing the note
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = 0;
    flushSettingsSync();
  }
  const current = {id: crypto.randomUUID(), input, latest: null, sending: false, started: false};
  gesture = current;
  newestId = current.id;
  hasVoices = true;
  points = [];
  lastMoveSample = {x: point.x, y: point.y, at: performance.now()};
  velocity = 0;
  showPosition(point, 0);
  pad.classList.add("playing");
  controls();
  tell("");

  call("begin", {gestureId: current.id, ...point, velocity: 0}).then(result => {
    prepared = true;
    if (newestId === current.id) {
      meters(result);
      if (Number.isInteger(result.region)) {
        clearPlayback();
        soundingRegion = result.region;
        const full = model.regions.length === 1 && model.regions[0].start === 0 && model.regions[0].end === model.source.frames;
        $("last-region").value = full ? "全片" : "R" + (result.region + 1);
        for (const [i, button] of Array.from($("regions").children).entries()) {
          button.classList.toggle("sounding", i === result.region);
        }
        drawWave();
        playback = {
          id: current.id,
          ...model.regions[result.region],
          loop: model.mode === "loop",
          offset: 0,
          at: performance.now(),
          speed: result.speed,
        };
        animatePlayback();
      }
    }
    if (gesture !== current) return;
    current.started = true;
    moveVoice(current);
  }).catch(error => {
    if (gesture === current) finish("cancel");
    report(error);
  });
  return true;
}

function move(input, point) {
  if (gesture?.input !== input) return;
  const v = updatePointerVelocity(point);
  showPosition(point, v);
  gesture.latest = {...point, velocity: v};
  moveVoice(gesture);
}

function finish(op) {
  const current = gesture;
  if (op === "cancel") {
    newestId = null;
    clearPlayback();
  }
  if (!current && (!hasVoices || op !== "cancel")) return;
  gesture = null;
  velocity = 0;
  $("velocity-meter").value = "0%";
  pad.classList.remove("playing");
  controls();
  if (current && typeof current.input === "number" && pad.hasPointerCapture(current.input)) {
    pad.releasePointerCapture(current.input);
  }
  if (op === "cancel") hasVoices = false;
  call(op, op === "cancel" ? {} : {gestureId: current.id}).then(result => {
    if (op !== "end" || playback?.id !== current.id || !playback.loop) return;
    const ms = result.releaseMs ?? 0;
    if (ms > 0) playback.releaseEnd = performance.now() + ms;
    else clearPlayback();
  }).catch(error => {
    if (current && playback?.id === current.id) clearPlayback();
    report(error);
  });
}

pad.addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.button !== 0) return;
  if (start(event.pointerId, pointFor(event))) {
    event.preventDefault();
    pad.focus({preventScroll: true});
    pad.setPointerCapture(event.pointerId);
  }
});
pad.addEventListener("pointermove", event => move(event.pointerId, pointFor(event)));
pad.addEventListener("pointerup", event => { if (gesture?.input === event.pointerId) finish("end"); });
for (const type of ["pointercancel", "lostpointercapture"]) {
  pad.addEventListener(type, event => { if (gesture?.input === event.pointerId) finish("cancel"); });
}
pad.addEventListener("keydown", event => {
  if (event.code === "Space") {
    event.preventDefault();
    if (!event.repeat) start("keyboard", position);
    return;
  }
  const delta = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]}[event.key];
  if (!delta || (gesture && gesture.input !== "keyboard")) return;
  event.preventDefault();
  const point = {x: clamp(position.x + delta[0] * 0.03), y: clamp(position.y + delta[1] * 0.03)};
  if (gesture) move("keyboard", point); else showPosition(point, 0);
});
pad.addEventListener("keyup", event => { if (event.code === "Space" && gesture?.input === "keyboard") finish("end"); });
pad.addEventListener("blur", () => { if (gesture?.input === "keyboard") finish("cancel"); });
window.addEventListener("blur", () => finish("cancel"));
window.addEventListener("pagehide", () => finish("cancel"));
document.addEventListener("visibilitychange", () => { if (document.hidden) finish("cancel"); });
window.addEventListener("message", event => {
  const workspacePort = new URLSearchParams(location.search).get("workspace");
  const parentOrigin = /^[0-9]{1,5}$/.test(workspacePort || "") ? "http://127.0.0.1:" + workspacePort : location.origin;
  if (event.source === parent && event.origin === parentOrigin && event.data?.type === "xy-deactivate") {
    finish("cancel");
  }
});
new IntersectionObserver(entries => {
  visible = entries[entries.length - 1].isIntersecting;
  if (visible) warmup(); else finish("cancel");
}).observe(document.documentElement);
new ResizeObserver(() => { drawWave(); drawTrail(); }).observe(document.querySelector("main"));

$("connect").addEventListener("click", () => {
  $("connect").disabled = true;
  if (host?.mine) { prepare("prepare", {}); return; }
  engine.acquire().then(() => prepare("prepare", {})).catch(error => { report(error); controls(); });
});

/* ── Waveform Region Interactions ─────────────────────────────────────────── */

function frameAt(event) {
  const rect = wave.getBoundingClientRect();
  return Math.round(clamp((event.clientX - rect.left) / rect.width) * model.source.frames);
}

function syncTimes() {
  if (!model) return;
  const {rate, duration} = model.source;
  for (const key of ["start", "end"]) {
    const input = $("region-" + key);
    input.value = draft ? String(Number((draft[key] / rate).toFixed(3))) : "";
    input.max = String(duration);
  }
  updateRegionButtons();
}

function isFullRegionList(regions = model?.regions || []) {
  return regions.length === 1 && regions[0].start === 0 && regions[0].end === model?.source?.frames;
}

function updateRegionButtons() {
  $("add-region").disabled = preparing || !draft || draft.end - draft.start < Math.min(480, model.source.frames);
  const full = isFullRegionList();
  $("remove-region").disabled = preparing || full || selectedRegion < 0 || selectedRegion >= (model?.regions?.length || 0);
  $("clear-regions").hidden = full;
  $("clear-regions").disabled = preparing;
}

function renderRegions() {
  const box = $("regions");
  box.replaceChildren();
  const full = isFullRegionList();
  model.regions.forEach((region, index) => {
    const item = document.createElement("button");
    item.type = "button";
    const dur = ((region.end - region.start) / model.source.rate).toFixed(2);
    item.textContent = full ? "全片" : `R${index + 1}`;
    item.title = full ? `整段素材 (${dur}s)` : `选区 R${index + 1}: ${(region.start / model.source.rate).toFixed(2)}s – ${(region.end / model.source.rate).toFixed(2)}s`;
    item.setAttribute("aria-pressed", String(index === selectedRegion));
    item.classList.toggle("sounding", index === soundingRegion);
    item.addEventListener("click", () => {
      selectedRegion = index;
      draft = {...region};
      syncTimes();
      drawWave();
      for (const [i, button] of Array.from(box.children).entries()) {
        button.setAttribute("aria-pressed", String(i === index));
      }
    });
    box.append(item);
  });
  syncTimes();
}

function setDraft(a, b) {
  selectedRegion = -1;
  draft = {start: Math.min(a, b), end: Math.max(a, b)};
  for (const button of $("regions").children) button.setAttribute("aria-pressed", "false");
  syncTimes();
  drawWave();
}

wave.addEventListener("pointerdown", event => {
  if (!model || preparing || !event.isPrimary || event.button !== 0) return;
  event.preventDefault();
  dragWave = {id: event.pointerId, start: frameAt(event)};
  wave.setPointerCapture(event.pointerId);
  setDraft(dragWave.start, dragWave.start);
});
wave.addEventListener("pointermove", event => {
  if (dragWave?.id === event.pointerId) setDraft(dragWave.start, frameAt(event));
});
wave.addEventListener("pointerup", event => {
  if (dragWave?.id !== event.pointerId) return;
  setDraft(dragWave.start, frameAt(event));
  dragWave = null;
});
for (const type of ["pointercancel", "lostpointercapture"]) {
  wave.addEventListener(type, () => { dragWave = null; });
}

for (const key of ["start", "end"]) {
  $("region-" + key).addEventListener("input", () => {
    const first = $("region-start").valueAsNumber, last = $("region-end").valueAsNumber;
    if (!model) return;
    const {rate, frames} = model.source;
    draft = Number.isFinite(first) && Number.isFinite(last) && first >= 0 && last <= frames / rate
      ? {start: Math.round(first * rate), end: Math.round(last * rate)}
      : null;
    selectedRegion = -1;
    for (const button of $("regions").children) button.setAttribute("aria-pressed", "false");
    updateRegionButtons();
    drawWave();
  });
}

$("add-region").addEventListener("click", () => {
  if (!model || !draft) return;
  const {frames} = model.source;
  let regions = [...model.regions];
  if (isFullRegionList(regions)) regions = [];
  if (regions.some(r => r.start === draft.start && r.end === draft.end)) return tell("这个范围已在选区中。");
  if (regions.length >= 16) return tell("最多可设置 16 个选区。");
  regions.push({...draft});
  prepare("configure", {regions});
});
$("remove-region").addEventListener("click", () => {
  if (!model || selectedRegion < 0) return;
  const regions = model.regions.filter((_, i) => i !== selectedRegion);
  prepare("configure", {regions: regions.length ? regions : [{start: 0, end: model.source.frames}]});
});
$("clear-regions").addEventListener("click", () => {
  if (!model) return;
  prepare("configure", {regions: [{start: 0, end: model.source.frames}]});
});

$("import-nuendo").addEventListener("click", () => prepare("importNuendo"));
$("import-audio").addEventListener("click", () => prepare("import"));
$("demo").addEventListener("click", () => prepare("demo"));
$("mode").addEventListener("change", () => prepare("configure", {mode: $("mode").value}));

/* ── Live Slot-Based Modulation & Quadrant Editor ─────────────────────────── */

function settingsOf(result) {
  if (!result?.targets) return null;
  return structuredClone({
    bindings: result.bindings,
    quadrants: result.quadrants,
    releaseMs: result.releaseMs,
  });
}

function activeTargets(settings) {
  const used = new Set();
  if (!settings?.bindings) return used;
  for (const scope of Object.keys(QUADRANTS)) {
    const rules = new Map(settings.bindings.map(row => [row.target, row.axis]));
    for (const row of settings.quadrants?.[scope] || []) rules.set(row.target, row.axis);
    for (const [target, axis] of rules) {
      if (axis && axis !== "off") used.add(target);
    }
  }
  return used;
}

function targetCount(settings) {
  const used = activeTargets(settings);
  if ((settings?.releaseMs ?? 0) > (model?.nativeReleaseMs ?? 120)) used.add("gain");
  return used.size;
}

function updateBudget() {
  const limit = model?.maxActiveTargets;
  const count = editing ? targetCount(editing) : 0;
  $("release-budget").hidden = !((editing?.releaseMs ?? 0) > (model?.nativeReleaseMs ?? 120));
  const excess = Number.isInteger(limit) ? Math.max(0, count - limit) : 0;
  $("target-count").textContent = Number.isInteger(limit) ? `已用 ${count} / ${limit} 路` : "";
  const alertBox = $("target-limit-message");
  alertBox.hidden = excess === 0;
  alertBox.textContent = excess
    ? `当前启用了 ${count} 路声部参数（上限 ${limit} 路），请移除 ${excess} 项或将松手淡出调回 120 ms 内。`
    : "";
  return excess === 0;
}

function currentRules() {
  if (!editing) return [];
  return editScope === "base" ? editing.bindings : editing.quadrants[editScope];
}

function setCurrentRules(rows) {
  if (editScope === "base") editing.bindings = rows;
  else editing.quadrants[editScope] = rows;
}

function validSettings(cfg) {
  if (!cfg || !model?.targets) return false;
  if (!Number.isInteger(cfg.releaseMs) || cfg.releaseMs < 0 || cfg.releaseMs > 10000) return false;
  const catalog = new Map(model.targets.map(t => [t.key, t]));
  const checkRows = (rows, allowOff) => rows.every(row => {
    const spec = catalog.get(row.target);
    if (!spec) return false;
    if (row.axis === "off") return allowOff;
    return Number.isFinite(row.min) && Number.isFinite(row.max)
      && row.min >= spec.lo && row.min <= spec.hi
      && row.max >= spec.lo && row.max <= spec.hi;
  });
  return checkRows(cfg.bindings, false)
    && Object.keys(QUADRANTS).every(k => checkRows(cfg.quadrants[k] || [], true));
}

async function flushSettingsSync() {
  clearTimeout(syncTimer);
  syncTimer = 0;
  if (!editing || !updateBudget() || !validSettings(editing)) return;
  if (syncing) {
    pendingSync = true;
    return;
  }
  syncing = true;
  $("binding-status").textContent = "同步中…";
  try {
    const payload = structuredClone(editing);
    const next = await call("configure", payload);
    model = next;
    renderMeterOutputs(editing);
    renderPresets();
    updateQuadChips();
    axisLabels(pad.dataset.quadrant);
    $("binding-status").textContent = "已实时生效并保存";
    tell("");
  } catch (error) {
    $("binding-status").textContent = "参数未生效";
    report(error);
  } finally {
    syncing = false;
    if (pendingSync) {
      pendingSync = false;
      flushSettingsSync();
    }
  }
}

function scheduleSync(immediate = false) {
  clearTimeout(syncTimer);
  syncTimer = 0;
  updateQuadChips();
  axisLabels(pad.dataset.quadrant);
  if (!updateBudget()) {
    $("binding-status").textContent = "超出通道上限，待调整";
    return;
  }
  if (!validSettings(editing)) {
    $("binding-status").textContent = "请输入有效范围内的数值";
    return;
  }
  if (immediate) {
    flushSettingsSync();
  } else {
    $("binding-status").textContent = "调整中…";
    syncTimer = setTimeout(flushSettingsSync, 140);
  }
}

document.addEventListener("change", event => {
  if (syncTimer && event.target.matches('input[type="range"],input[type="number"]')) flushSettingsSync();
});

function matchesPreset(presetId) {
  if (!editing || !model) return false;
  if (presetId === "basic") {
    return editing.releaseMs === 18
      && editing.bindings.length === 2
      && editing.bindings.some(b => b.target === "speed" && b.axis === "x" && b.min === 0.5 && b.max === 2)
      && editing.bindings.some(b => b.target === "cutoff" && b.axis === "y" && b.min === 160 && b.max === 16000)
      && Object.values(editing.quadrants).every(rows => rows.length === 0);
  }
  return false;
}

let activePresetHint = "";

function renderPresets() {
  const box = $("preset-list");
  box.replaceChildren();
  const presets = model?.presets || [];
  box.hidden = !presets.length;
  for (const p of presets) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-btn";
    const isBasic = p.id === "basic" && !activePresetHint && matchesPreset("basic");
    if (activePresetHint === p.id || isBasic) btn.classList.add("active");
    const title = document.createElement("strong");
    title.textContent = p.label;
    const desc = document.createElement("span");
    desc.textContent = p.desc;
    btn.append(title, desc);
    btn.addEventListener("click", async () => {
      if (preparing) return;
      activePresetHint = p.id;
      try {
        const next = await call("configure", {preset: p.id});
        showModel(next, true);
        $("binding-status").textContent = `已切换预设：${p.label}`;
      } catch (err) {
        report(err);
      }
    });
    box.append(btn);
  }
}

function axisText(axis, local) {
  const names = {
    x: local ? "区内 X" : "X 轴",
    y: local ? "区内 Y" : "Y 轴",
    velocity: "手势移速",
    fixed: "固定值",
    off: "在此区关闭",
  };
  return names[axis] || axis;
}

function rangeBarGeometry(spec, minVal, maxVal) {
  const toNorm = v => {
    const clamped = clamp(v, spec.lo, spec.hi);
    if (spec.logarithmic && spec.lo >= 0) {
      const shift = spec.lo === 0 ? 20 : 0;
      return Math.log((clamped + shift) / (spec.lo + shift)) / Math.log((spec.hi + shift) / (spec.lo + shift));
    }
    return (clamped - spec.lo) / (spec.hi - spec.lo || 1);
  };
  const a = toNorm(minVal), b = toNorm(maxVal);
  const left = Math.min(a, b) * 100;
  const width = Math.max(3, Math.abs(b - a) * 100);
  return {left, width};
}

function renderInheritedBar(catalogMap) {
  const box = $("inherited-bar");
  box.replaceChildren();
  if (editScope === "base" || !editing) {
    box.hidden = true;
    return;
  }
  const overridden = new Set((editing.quadrants[editScope] || []).map(r => r.target));
  const inherited = editing.bindings.filter(b => !overridden.has(b.target));
  if (!inherited.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const title = document.createElement("div");
  title.className = "inherited-title";
  title.textContent = "当前继承自「整板基础」的参数（点选可在此象限单独改写或关闭）：";
  const chips = document.createElement("div");
  chips.className = "inherited-chips";

  for (const baseRule of inherited) {
    const info = catalogMap.get(baseRule.target);
    if (!info) continue;
    const chip = document.createElement("span");
    chip.className = "inh-chip";
    const summary = baseRule.axis === "fixed"
      ? `${info.label}: ${baseRule.min}`
      : `${info.label} (${axisText(baseRule.axis, false)} ${baseRule.min}→${baseRule.max})`;
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.textContent = "改写";
    editBtn.onclick = () => {
      activePresetHint = "";
      editing.quadrants[editScope].push({...baseRule});
      renderBindingEditor();
      scheduleSync(true);
    };
    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.textContent = "关闭";
    muteBtn.onclick = () => {
      activePresetHint = "";
      editing.quadrants[editScope].push({axis: "off", target: baseRule.target, min: info.neutral, max: info.neutral});
      renderBindingEditor();
      scheduleSync(true);
    };
    chip.append(summary, editBtn, muteBtn);
    chips.append(chip);
  }
  box.append(title, chips);
}

function renderAddDropdown(catalogMap) {
  const select = $("add-target");
  const btn = $("add-target-btn");
  select.replaceChildren();
  if (!model?.targets || !editing) {
    select.disabled = btn.disabled = true;
    return;
  }
  const existing = new Set(currentRules().map(r => r.target));
  const remaining = model.targets.filter(t => !existing.has(t.key));
  if (!remaining.length) {
    select.add(new Option("全部 14 项参数均已在此区配置", ""));
    select.disabled = btn.disabled = true;
    return;
  }
  const placeholder = new Option(`＋ 选择要添加的声部参数（剩余 ${remaining.length} 项可选）…`, "");
  select.add(placeholder);
  const byGroup = new Map();
  for (const item of remaining) {
    const g = item.group || "其他";
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(item);
  }
  for (const [groupName, items] of byGroup) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = groupName;
    for (const item of items) {
      const unitSuffix = item.unit ? ` (${item.unit})` : "";
      optgroup.append(new Option(`${item.label}${unitSuffix}`, item.key));
    }
    select.append(optgroup);
  }
  select.disabled = false;
  btn.disabled = false;
}

function addTargetSlot(targetKey) {
  if (!targetKey || !editing || !model?.targets) return;
  const info = model.targets.find(t => t.key === targetKey);
  if (!info) return;
  const rules = currentRules();
  if (rules.some(r => r.target === targetKey)) return;
  activePresetHint = "";
  const inherited = editScope !== "base" ? editing.bindings.find(b => b.target === targetKey) : null;
  const defaultAxis = inherited?.axis || (rules.some(r => r.axis === "x") ? "y" : "x");
  rules.push({
    axis: defaultAxis,
    target: targetKey,
    min: inherited?.min ?? info.min,
    max: inherited?.max ?? info.max,
  });
  setCurrentRules(rules);
  renderBindingEditor();
  scheduleSync(true);
}

function renderBindingEditor() {
  const container = $("binding-fields");
  container.replaceChildren();

  for (const btn of document.querySelectorAll(".scope-picker [data-scope]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.scope === editScope));
  }
  if (editScope === "base") delete pad.dataset.editScope;
  else pad.dataset.editScope = editScope;

  const local = editScope !== "base";
  $("scope-hint").textContent = local
    ? `${QUADRANTS[editScope]}区独立调制 · 区内 X 从中线到外侧，区内 Y 从中线到上下边缘，跨中线自动平滑防跳音。`
    : "整板基础作用于全区域；右侧四个象限默认继承整板，可点选任一象限单独叠加或关闭参数。";

  if (!editing || !model?.targets) {
    updateQuadChips();
    updateBudget();
    return;
  }

  const catalogMap = new Map(model.targets.map(t => [t.key, t]));
  renderInheritedBar(catalogMap);
  renderAddDropdown(catalogMap);

  const rules = currentRules();
  if (!rules.length) {
    const empty = document.createElement("div");
    empty.className = "slot-empty";
    empty.textContent = local
      ? `${QUADRANTS[editScope]}区当前完全继承整板基础设置。可从上方点「改写」或从下方「＋ 添加参数」赋予该区独特音色。`
      : "当前没有启用全局调制参数。可从下方「＋ 添加参数」绑定 X 轴、Y 轴或手势移速。";
    container.append(empty);
    updateQuadChips();
    updateBudget();
    return;
  }

  rules.forEach((rule, index) => {
    const info = catalogMap.get(rule.target);
    if (!info) return;

    const card = document.createElement("div");
    card.className = "binding-row" + (rule.axis === "off" ? " off-rule" : "");
    card.dataset.target = rule.target;

    const top = document.createElement("div");
    top.className = "slot-top";

    const title = document.createElement("div");
    title.className = "slot-title";
    const groupTag = document.createElement("span");
    groupTag.className = "slot-group";
    groupTag.textContent = info.group || "声音";
    const nameEl = document.createElement("span");
    nameEl.className = "slot-name";
    nameEl.textContent = info.label;
    title.append(groupTag, nameEl);
    if (info.unit) {
      const unitEl = document.createElement("span");
      unitEl.className = "slot-unit";
      unitEl.textContent = info.unit;
      title.append(unitEl);
    }

    const actions = document.createElement("div");
    actions.className = "slot-actions";

    const axisSelect = document.createElement("select");
    axisSelect.className = "slot-axis";
    axisSelect.ariaLabel = `${info.label} 控制方式`;
    axisSelect.add(new Option(local ? "区内 X" : "X 轴", "x"));
    axisSelect.add(new Option(local ? "区内 Y" : "Y 轴", "y"));
    axisSelect.add(new Option("手势移速", "velocity"));
    axisSelect.add(new Option("固定值", "fixed"));
    if (local) axisSelect.add(new Option("在此区关闭", "off"));
    axisSelect.value = rule.axis;

    const revBtn = document.createElement("button");
    revBtn.type = "button";
    revBtn.className = "slot-rev ghost";
    revBtn.title = "交换起始值与终止值（反向映射）";
    revBtn.textContent = "⇄ 反向";
    revBtn.hidden = rule.axis === "fixed" || rule.axis === "off";

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "slot-del";
    delBtn.title = local ? "移除此区覆盖（恢复继承整板）" : "移除此调制项";
    delBtn.textContent = "×";

    actions.append(axisSelect, revBtn, delBtn);
    top.append(title, actions);
    card.append(top);

    if (rule.axis !== "off") {
      const rangeRow = document.createElement("div");
      const isFixed = rule.axis === "fixed";
      rangeRow.className = "slot-range" + (isFixed ? " fixed-mode" : "");

      const minLabel = document.createElement("label");
      minLabel.className = "slot-field";
      const minText = document.createElement("span");
      minText.textContent = isFixed ? `固定值 (${info.lo}..${info.hi})` : "起始值";
      const minInput = document.createElement("input");
      minInput.type = "number";
      minInput.step = "any";
      minInput.min = String(info.lo);
      minInput.max = String(info.hi);
      minInput.value = String(rule.min);
      minLabel.append(minText, minInput);

      const bar = document.createElement("div");
      bar.className = "range-meter";
      const fill = document.createElement("div");
      fill.className = "range-fill";
      const paintBar = () => {
        const {left, width} = rangeBarGeometry(info, rule.min, isFixed ? rule.min : rule.max);
        fill.style.left = left + "%";
        fill.style.width = width + "%";
      };
      paintBar();
      bar.append(fill);

      if (isFixed) {
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = "0";
        slider.max = "1000";
        const valToSlider = v => {
          const c = clamp(v, info.lo, info.hi);
          if (info.logarithmic && info.lo >= 0) {
            const s = info.lo === 0 ? 20 : 0;
            return Math.round(1000 * Math.log((c + s) / (info.lo + s)) / Math.log((info.hi + s) / (info.lo + s)));
          }
          return Math.round(1000 * (c - info.lo) / (info.hi - info.lo || 1));
        };
        const sliderToVal = raw => {
          const t = Number(raw) / 1000;
          if (info.logarithmic && info.lo >= 0) {
            const s = info.lo === 0 ? 20 : 0;
            const val = (info.lo + s) * Math.pow((info.hi + s) / (info.lo + s), t) - s;
            return Number(val.toPrecision(4));
          }
          return Number((info.lo + (info.hi - info.lo) * t).toFixed(2));
        };
        slider.value = String(valToSlider(rule.min));
        slider.oninput = () => {
          activePresetHint = "";
          const v = clamp(sliderToVal(slider.value), info.lo, info.hi);
          rule.min = rule.max = v;
          minInput.value = String(v);
          scheduleSync(false);
        };
        minInput.oninput = () => {
          activePresetHint = "";
          const v = minInput.valueAsNumber;
          if (Number.isFinite(v)) {
            rule.min = rule.max = v;
            if (v >= info.lo && v <= info.hi) slider.value = String(valToSlider(v));
          }
          scheduleSync(false);
        };
        rangeRow.append(minLabel, slider);
      } else {
        const arrow = document.createElement("span");
        arrow.className = "slot-arrow";
        arrow.textContent = rule.min <= rule.max ? "→" : "←";

        const maxLabel = document.createElement("label");
        maxLabel.className = "slot-field";
        const maxText = document.createElement("span");
        maxText.textContent = "终止值";
        const maxInput = document.createElement("input");
        maxInput.type = "number";
        maxInput.step = "any";
        maxInput.min = String(info.lo);
        maxInput.max = String(info.hi);
        maxInput.value = String(rule.max);
        maxLabel.append(maxText, maxInput);

        const onRangeEdit = () => {
          activePresetHint = "";
          rule.min = minInput.valueAsNumber;
          rule.max = maxInput.valueAsNumber;
          if (Number.isFinite(rule.min) && Number.isFinite(rule.max)) {
            arrow.textContent = rule.min <= rule.max ? "→" : "←";
            paintBar();
          }
          scheduleSync(false);
        };
        minInput.oninput = onRangeEdit;
        maxInput.oninput = onRangeEdit;

        revBtn.onclick = () => {
          activePresetHint = "";
          const tmp = rule.min;
          rule.min = rule.max;
          rule.max = tmp;
          minInput.value = String(rule.min);
          maxInput.value = String(rule.max);
          arrow.textContent = rule.min <= rule.max ? "→" : "←";
          paintBar();
          scheduleSync(true);
        };

        rangeRow.append(minLabel, arrow, maxLabel);
        card.append(rangeRow, bar);
      }
      if (isFixed) card.append(rangeRow);
    }

    axisSelect.onchange = () => {
      activePresetHint = "";
      const prevAxis = rule.axis;
      rule.axis = axisSelect.value;
      if (rule.axis === "fixed") {
        rule.max = rule.min;
      } else if (prevAxis === "fixed" || prevAxis === "off") {
        rule.min = info.min;
        rule.max = info.max;
      }
      renderBindingEditor();
      scheduleSync(true);
    };

    delBtn.onclick = () => {
      activePresetHint = "";
      const nextRules = currentRules().filter((_, idx) => idx !== index);
      setCurrentRules(nextRules);
      renderBindingEditor();
      scheduleSync(true);
    };

    container.append(card);
  });

  updateQuadChips();
  updateBudget();
}

for (const button of document.querySelectorAll(".scope-picker [data-scope]")) {
  button.addEventListener("click", () => {
    if (editScope === button.dataset.scope) return;
    editScope = button.dataset.scope;
    renderBindingEditor();
  });
}

$("add-target").addEventListener("change", event => {
  if (event.target.value) addTargetSlot(event.target.value);
});
$("add-target-btn").addEventListener("click", () => {
  const select = $("add-target");
  if (select.value) addTargetSlot(select.value);
  else if (select.options.length > 1) addTargetSlot(select.options[1].value);
});

$("release-slider").addEventListener("input", event => {
  if (!editing) return;
  activePresetHint = "";
  const ms = Math.round(event.target.valueAsNumber);
  editing.releaseMs = ms;
  syncReleaseInputs(ms);
  scheduleSync(false);
});
$("release-ms").addEventListener("input", event => {
  if (!editing) return;
  activePresetHint = "";
  const raw = event.target.valueAsNumber;
  editing.releaseMs = Number.isFinite(raw) ? Math.round(raw) : NaN;
  if (Number.isFinite(editing.releaseMs)) {
    $("release-slider").value = String(clamp(editing.releaseMs, 0, 2500));
    $("release-readout").textContent = formatRelease(clamp(editing.releaseMs, 0, 10000));
  }
  scheduleSync(false);
});

$("reset-preset").addEventListener("click", () => {
  activePresetHint = "basic";
  prepare("configure", {resetPreset: true}).then(() => {
    $("binding-status").textContent = "已恢复基础预设";
  });
});

/* ── Boot & Engine Subscription ───────────────────────────────────────────── */

if (engine?.xyPerformance) {
  engine.subscribe((state, error) => {
    const changed = host?.active?.pid !== state?.active?.pid || host?.mine !== state?.mine;
    host = state;
    if (changed) {
      prepared = false;
      if (!state?.mine) {
        newestId = null;
        clearPlayback();
        gesture = null;
        hasVoices = false;
        pad.classList.remove("playing");
      }
      warmup();
    }
    if (error) tell(error);
    controls();
  });
  call("status").then(result => { if (!model) showModel(result, true); }).catch(report);
} else {
  tell("工作台连接尚未就绪，请点顶部「↻ 刷新工作台」或重开面板。");
  controls();
}
