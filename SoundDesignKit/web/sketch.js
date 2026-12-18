// Drawing page: the designer describes a sound and draws its energy curves; the agent reads them.
(() => {
  const $ = id => document.getElementById(id);
  const call = (op, args) => window.VenusHarken.soundDesign(op, args);
  const COLORS = ['#f2b880', '#8fc7f0', '#e79ac1', '#d6d67a', '#b9a4ee', '#7fd6d0', '#f09a8a', '#9fd08a'];
  const WHOLE_COLOR = '#a3dfc4';
  // The whole stays solid; each layer keeps its own dash pattern so lines differ by more than colour.
  const DASHES = [[9, 5], [2, 4], [12, 4, 2, 4], [16, 5], [6, 3, 2, 3, 2, 3], [4, 4], [14, 3, 4, 3], [1, 5]];
  const LABEL_FONT = '"Segoe UI", "Microsoft YaHei UI", sans-serif';
  const NEW_RATE = 48000, MAX_FRAMES = 6000000, HANDLE = 9, HISTORY = 60;
  const canvas = $('canvas'), ctx = canvas.getContext('2d');
  const margin = {left: 46, right: 14, top: 14, bottom: 28};
  // Points are {t: seconds from the start, l: level 0..1}, ordered by time.
  let projects = [], doc = null, active = 'whole', mode = 'pen', dirty = false, busy = false;
  let undoStack = [], stroke = null, drag = null, listTimer = null, staleRevision = 0;
  const draftPrefix = 'venus.sound-design.draft.';
  let draftStorage;
  try { draftStorage = window.localStorage; } catch { /* Embedded browsers may disable storage. */ }
  let draftKey = '', releaseDraft, recoverable = false, refreshing = false;

  function persistDraft() {
    if (!dirty) return;
    try {
      if (!draftKey) {
        draftKey = draftPrefix + crypto.randomUUID();
        if (navigator.locks) {
          const lifetime = new Promise(resolve => { releaseDraft = resolve; });
          navigator.locks.request(draftKey, () => lifetime).catch(() => {});
        }
      }
      draftStorage.setItem(draftKey, JSON.stringify({doc, active, mode, updated:Date.now()}));
      recoverable = true;
    } catch {
      recoverable = false;
      say('浏览器无法暂存这份草图，请在离开前保存。', true);
    }
  }
  function clearDraft() {
    if (draftKey) draftStorage?.removeItem(draftKey);
    releaseDraft?.(); releaseDraft = null;
    draftKey = ''; recoverable = false;
  }

  function say(text, error) {
    $('feedback').textContent = text || '';
    $('feedback').classList.toggle('error', Boolean(error));
  }
  const MESSAGES = {
    revision_conflict: 'AI 或另一个窗口已经保存了更新的版本。你画的还在屏幕上；点「重新载入」查看新版本。',
    already_exists: '这个名字已经用过了，请换一个名字。',
  };
  function explain(error) {
    const found = /^\[([a-z_]+)\]\s*(.*)$/s.exec(error.message || '');
    if (!found) return error.message || '操作没有完成。';
    if (/Every timeline layer must have a design layer/.test(found[2])) return '有一层已经选好了素材，不能删除。';
    if (/beyond timeline|ends at frame/.test(found[2])) return '时长比已经摆好的素材短，请把时长调长。';
    return MESSAGES[found[1]] || found[2] || '操作没有完成。';
  }

  // ---- project documents -------------------------------------------------
  function fromProject(p) {
    const rate = p.sample_rate;
    const points = curve => curve.map(point => ({t: point.frame / rate, l: point.level}));
    const placed = new Set(p.layers.map(layer => layer.id));
    return {
      name: p.name, isNew: false, base: p.revision, rate, seconds: p.duration_frames / rate,
      brief: p.brief, skill: p.design.skill || '', notes: p.design.notes || '',
      request: p.design.request || '', stage: p.design.stage || null, whole: points(p.design.target),
      layers: p.design.layers.map(layer => ({
        id: layer.id, role: layer.role, notes: layer.notes || '', search_terms: layer.search_terms || [],
        points: points(layer.target), placed: placed.has(layer.id), proposed: layer.author === 'agent',
        check: (p.checks || {})[layer.id] || null})),
      // One recording can stand for the whole sound; it is placed without a layer of its own.
      wholeLayer: placed.has('whole') && !p.design.layers.some(layer => layer.id === 'whole')
        ? {placed: true, check: (p.checks || {}).whole || null} : null,
    };
  }
  function blank() {
    return {name: '', isNew: true, base: 0, rate: NEW_RATE, seconds: 1, brief: '', skill: '', notes: '',
            request: '', stage: null, whole: [], layers: [], wholeLayer: null};
  }
  function activePoints() {
    if (active === 'whole') return doc.whole;
    const layer = doc.layers.find(item => item.id === active);
    return layer ? layer.points : doc.whole;
  }
  function setActivePoints(points) {
    const layer = doc.layers.find(item => item.id === active);
    if (active !== 'whole' && layer) { layer.points = points; adopt(layer); } else doc.whole = points;
  }
  // A layer the agent proposed becomes the designer's own as soon as the designer changes it.
  function adopt(layer) {
    if (!layer.proposed) return;
    layer.proposed = false;
    const mark = document.querySelector('#chips [data-curve="' + layer.id + '"] .proposed');
    if (mark) mark.remove();
  }
  const REASONS = {not_selected: '这一层的素材不是经工具选样得到的'};
  function checkText(layer) {
    const check = layer.check;
    if (!check || check.verified) return '';
    const why = check.reasons.map(reason => REASONS[reason] || reason).join('；');
    return check.accepted ? why + '。AI 说明的理由：' + check.accepted : why + '。交付时会被拦下。';
  }
  function colorOf(key) {
    if (key === 'whole') return WHOLE_COLOR;
    return COLORS[doc.layers.findIndex(item => item.id === key) % COLORS.length];
  }
  function dashOf(key) {
    if (key === 'whole') return [];
    return DASHES[doc.layers.findIndex(item => item.id === key) % DASHES.length];
  }
  function labelOf(key) {
    if (key === 'whole') return '整体';
    const index = doc.layers.findIndex(item => item.id === key);
    return doc.layers[index].role.trim() || '分层 ' + (index + 1);
  }
  function toCurve(points, frames) {
    const byFrame = new Map();
    for (const point of points) {
      const frame = Math.round(point.t * doc.rate);
      if (frame >= 0 && frame <= frames) byFrame.set(frame, Math.round(Math.min(1, Math.max(0, point.l)) * 10000) / 10000);
    }
    return [...byFrame].sort((a, b) => a[0] - b[0]).map(([frame, level]) => ({frame, level}));
  }
  function build() {
    const name = $('name').value.trim(), brief = $('brief').value.trim();
    if (!name) throw Error('请先填写名称。');
    if (!brief) throw Error('请先写下需求。');
    const frames = Math.round(doc.seconds * doc.rate);
    if (!(frames >= 1 && frames <= MAX_FRAMES)) throw Error('时长要在 0.05 到 120 秒之间。');
    const drawn = (points, label) => {
      const curve = toCurve(points, frames);
      if (curve.length < 2 || !curve.some(point => point.level > 0)) throw Error('「' + label + '」还没有画。');
      return curve;
    };
    const design = {target: drawn(doc.whole, '整体'), layers: doc.layers.map((layer, index) => {
      const role = layer.role.trim() || '分层 ' + (index + 1);
      const item = {id: layer.id, role, target: drawn(layer.points, role)};
      if (layer.notes.trim()) item.notes = layer.notes.trim();
      if (layer.search_terms.length) item.search_terms = layer.search_terms;
      return item;
    })};
    const skill = $('skill').value.trim();
    if (skill) design.skill = skill;
    if (doc.notes) design.notes = doc.notes;
    return {name, brief, frames, design};
  }

  // ---- curve geometry ----------------------------------------------------
  function levelAt(points, t) {
    if (!points.length || t < points[0].t || t > points[points.length - 1].t) return 0;
    for (let i = 1; i < points.length; i++) {
      if (t <= points[i].t) {
        const a = points[i - 1], b = points[i];
        return b.t === a.t ? b.l : a.l + (b.l - a.l) * (t - a.t) / (b.t - a.t);
      }
    }
    return points[points.length - 1].l;
  }
  // Keep the points that carry the shape of a drawn line.
  // Source: Ramer (1972) and Douglas & Peucker (1973) line simplification.
  function simplify(points, tolerance) {
    if (points.length < 3) return points.slice();
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const spans = [[0, points.length - 1]];
    while (spans.length) {
      const [first, last] = spans.pop();
      const a = points[first], b = points[last];
      const dx = (b.t - a.t) / doc.seconds, dy = b.l - a.l, length = Math.hypot(dx, dy) || 1;
      let worst = 0, index = -1;
      for (let i = first + 1; i < last; i++) {
        const distance = Math.abs(dy * (points[i].t - a.t) / doc.seconds - dx * (points[i].l - a.l)) / length;
        if (distance > worst) { worst = distance; index = i; }
      }
      if (worst > tolerance) { keep[index] = 1; spans.push([first, index], [index, last]); }
    }
    return points.filter((_, i) => keep[i]);
  }
  function clipToLength(points, seconds) {
    if (!points.length || points[points.length - 1].t <= seconds) return points;
    const kept = points.filter(point => point.t < seconds);
    if (kept.length) kept.push({t: seconds, l: levelAt(points, seconds)});
    return kept;
  }
  function sumLayers() {
    const times = new Set([0, doc.seconds]);
    for (let i = 0; i <= 240; i++) times.add(doc.seconds * i / 240);
    for (const layer of doc.layers) for (const point of layer.points) times.add(point.t);
    // Layers are treated as unrelated sounds, so their powers add.
    let points = [...times].sort((a, b) => a - b).map(t => ({
      t, l: Math.sqrt(doc.layers.reduce((sum, layer) => sum + levelAt(layer.points, t) ** 2, 0))}));
    const peak = Math.max(...points.map(point => point.l));
    if (!(peak > 0)) return null;
    points = points.map(point => ({t: point.t, l: point.l / peak}));
    const first = points.findIndex(point => point.l > 0), last = points.findLastIndex(point => point.l > 0);
    return simplify(points.slice(Math.max(0, first - 1), last + 2), .006);
  }

  // ---- drawing -----------------------------------------------------------
  function plot() {
    const box = canvas.getBoundingClientRect();
    return {width: box.width, height: box.height, w: box.width - margin.left - margin.right,
            h: box.height - margin.top - margin.bottom};
  }
  const xOf = (t, p) => margin.left + t / doc.seconds * p.w;
  const yOf = (l, p) => margin.top + (1 - l) * p.h;
  function toPoint(event) {
    const box = canvas.getBoundingClientRect(), p = plot();
    return {t: Math.min(doc.seconds, Math.max(0, (event.clientX - box.left - margin.left) / p.w * doc.seconds)),
            l: Math.min(1, Math.max(0, 1 - (event.clientY - box.top - margin.top) / p.h))};
  }
  function timeLabel(t) {
    return doc.seconds <= 2 ? Math.round(t * 1000) + ' ms' : (Math.round(t * 100) / 100) + ' s';
  }
  function trace(points, p) {
    ctx.beginPath();
    ctx.moveTo(xOf(points[0].t, p), yOf(0, p));
    for (const point of points) ctx.lineTo(xOf(point.t, p), yOf(point.l, p));
    ctx.lineTo(xOf(points[points.length - 1].t, p), yOf(0, p));
  }
  // Put each curve's name beside the line, where that line runs furthest from the others.
  function placeLabels(curves, p) {
    const placed = [];
    const order = curves.filter(([key]) => key === active).concat(curves.filter(([key]) => key !== active));
    for (const [key, points] of order) {
      if (!points.length) continue;
      const selected = key === active;
      const full = labelOf(key), text = full.length > 14 ? full.slice(0, 13) + '…' : full;
      ctx.font = (selected ? '700 13px ' : '600 12px ') + LABEL_FONT;
      const width = ctx.measureText(text).width + 10, height = selected ? 20 : 18;
      const first = points[0].t, last = points[points.length - 1].t;
      const peak = Math.max(...points.map(point => point.l));
      const spots = [];
      for (let i = 0; i <= 60; i++) {
        const t = first + (last - first) * i / 60, level = levelAt(points, t);
        if (level < peak * .3) continue;
        let apart = Infinity;
        for (const [other, others] of curves) {
          if (other !== key && others.length) apart = Math.min(apart, Math.abs(level - levelAt(others, t)) * p.h);
        }
        spots.push({x: xOf(t, p), y: yOf(level, p), score: Math.min(apart, 60) + level * 6});
      }
      spots.sort((a, b) => b.score - a.score);
      let box = null;
      for (const spot of spots) {
        for (const top of [spot.y - height - 7, spot.y + 7]) {
          const left = Math.min(margin.left + p.w - width - 2, Math.max(margin.left + 2, spot.x - width / 2));
          if (top < margin.top + 1 || top + height > margin.top + p.h - 1) continue;
          if (placed.some(b => left < b.left + b.width + 4 && b.left < left + width + 4 &&
                               top < b.top + b.height + 3 && b.top < top + height + 3)) continue;
          box = {left, top, width, height, x: spot.x, y: spot.y};
          break;
        }
        if (box) break;
      }
      if (!box) continue;
      placed.push(box);
      ctx.fillStyle = '#10171a'; ctx.globalAlpha = .86;
      ctx.beginPath(); ctx.roundRect(box.left, box.top, box.width, box.height, 3); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colorOf(key); ctx.lineWidth = 1; ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(box.x, box.y);
      ctx.lineTo(box.x, box.top > box.y ? box.top : box.top + box.height); ctx.stroke();
      ctx.fillStyle = colorOf(key); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, box.left + box.width / 2, box.top + box.height / 2 + .5);
    }
  }
  function paint() {
    if (!doc) return;
    const ratio = window.devicePixelRatio || 1, p = plot();
    if (canvas.width !== Math.round(p.width * ratio) || canvas.height !== Math.round(p.height * ratio)) {
      canvas.width = Math.round(p.width * ratio);
      canvas.height = Math.round(p.height * ratio);
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, p.width, p.height);
    ctx.font = '11px ' + LABEL_FONT;
    ctx.lineWidth = 1;
    for (const level of [0, .25, .5, .75, 1]) {
      ctx.strokeStyle = level ? '#222e33' : '#46565b';
      ctx.beginPath(); ctx.moveTo(margin.left, yOf(level, p) + .5); ctx.lineTo(margin.left + p.w, yOf(level, p) + .5); ctx.stroke();
      ctx.fillStyle = '#8a9a9b'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(level === 1 ? '最响' : level === 0 ? '无声' : String(level), margin.left - 6, yOf(level, p));
    }
    const step = [.005, .01, .02, .05, .1, .2, .5, 1, 2, 5, 10, 20, 30].find(size => doc.seconds / size <= 12) || 60;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let t = 0; t <= doc.seconds + 1e-9; t += step) {
      ctx.strokeStyle = '#222e33';
      ctx.beginPath(); ctx.moveTo(xOf(t, p) + .5, margin.top); ctx.lineTo(xOf(t, p) + .5, margin.top + p.h); ctx.stroke();
      ctx.fillStyle = '#8a9a9b';
      ctx.textAlign = xOf(t, p) > p.width - 34 ? 'right' : 'center';
      ctx.fillText(timeLabel(t), ctx.textAlign === 'right' ? p.width - 4 : xOf(t, p), margin.top + p.h + 7);
    }
    const curves = [['whole', doc.whole], ...doc.layers.map(layer => [layer.id, layer.points])];
    for (const [key, points] of curves.filter(([key]) => key !== active).concat(curves.filter(([key]) => key === active))) {
      if (!points.length) continue;
      const selected = key === active;
      trace(points, p);
      ctx.strokeStyle = colorOf(key);
      ctx.lineJoin = 'round';
      if (selected) { ctx.fillStyle = colorOf(key); ctx.globalAlpha = .1; ctx.fill(); }
      // Stroke the curve alone so the dash pattern does not run down the closing edges.
      ctx.beginPath();
      points.forEach((point, i) => ctx[i ? 'lineTo' : 'moveTo'](xOf(point.t, p), yOf(point.l, p)));
      ctx.globalAlpha = selected ? 1 : .85;
      ctx.lineWidth = selected ? 3.5 : 1.6;
      ctx.setLineDash(dashOf(key));
      ctx.stroke();
      ctx.setLineDash([]);
      if (selected) {
        ctx.fillStyle = mode === 'point' ? '#10171a' : colorOf(key);
        for (const point of points) {
          ctx.beginPath(); ctx.arc(xOf(point.t, p), yOf(point.l, p), mode === 'point' ? 4.5 : 2, 0, 7);
          ctx.fill(); if (mode === 'point') { ctx.lineWidth = 2; ctx.stroke(); }
        }
      }
      ctx.globalAlpha = 1;
    }
    // Names stay out of the way while a line is being drawn or a point dragged.
    if (doc.layers.length && !stroke && !drag) placeLabels(curves, p);
    ctx.font = '11px ' + LABEL_FONT;
    if (stroke && stroke.length > 1) {
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.beginPath();
      stroke.forEach((point, i) => ctx[i ? 'lineTo' : 'moveTo'](xOf(point.t, p), yOf(point.l, p)));
      ctx.stroke();
    }
    if (!activePoints().length && !stroke) {
      ctx.fillStyle = '#8a9a9b'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '13px ' + LABEL_FONT;
      ctx.fillText('按住鼠标从左到右拖动，画出这条曲线的起落', margin.left + p.w / 2, margin.top + p.h / 2);
    }
  }

  // ---- editing -----------------------------------------------------------
  function remember() {
    undoStack.push(JSON.stringify({whole: doc.whole, layers: doc.layers, active}));
    if (undoStack.length > HISTORY) undoStack.shift();
    touched();
  }
  function touched() {
    dirty = true;
    queueMicrotask(persistDraft);
    $('revision').textContent = doc.isNew ? '尚未保存' : '第 ' + doc.base + ' 版 · 有未保存的修改';
  }
  function undo() {
    const last = undoStack.pop();
    if (!last) return;
    const state = JSON.parse(last);
    doc.whole = state.whole; doc.layers = state.layers; active = state.active;
    touched(); renderChips(); paint();
  }
  function commitStroke() {
    const drawn = stroke;
    stroke = null;
    if (!drawn || drawn.length < 2) return paint();
    const p = plot(), columns = new Map();
    // One level per pixel column, so a line drawn back over itself keeps its latest height.
    for (const point of drawn) columns.set(Math.round(xOf(point.t, p)), point);
    const line = simplify([...columns.values()].sort((a, b) => a.t - b.t), .008);
    if (line.length < 2) return paint();
    remember();
    const from = line[0].t, to = line[line.length - 1].t, old = activePoints(), gap = doc.seconds / 4000;
    // Pin the old line just outside the redrawn range so the rest keeps its exact shape.
    const pins = [from - gap, to + gap]
      .filter(t => old.length && t > old[0].t && t < old[old.length - 1].t)
      .map(t => ({t, l: levelAt(old, t)}));
    setActivePoints(old.filter(point => point.t < from - gap || point.t > to + gap).concat(pins, line).sort((a, b) => a.t - b.t));
    paint();
  }
  function hit(event) {
    const box = canvas.getBoundingClientRect(), p = plot(), points = activePoints();
    let best = -1, distance = HANDLE;
    points.forEach((point, i) => {
      const d = Math.hypot(xOf(point.t, p) - (event.clientX - box.left), yOf(point.l, p) - (event.clientY - box.top));
      if (d <= distance) { distance = d; best = i; }
    });
    return best;
  }
  function removePoint(index) {
    if (index < 0) return;
    remember();
    activePoints().splice(index, 1);
    paint();
  }
  canvas.addEventListener('pointerdown', event => {
    if (!doc || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    if (mode === 'pen') { stroke = [toPoint(event)]; return; }
    let index = hit(event);
    remember();
    if (index < 0) {
      const point = toPoint(event), points = activePoints();
      index = points.findIndex(item => item.t > point.t);
      if (index < 0) index = points.length;
      points.splice(index, 0, point);
    }
    drag = index;
    paint();
  });
  canvas.addEventListener('pointermove', event => {
    if (!doc) return;
    const point = toPoint(event);
    $('readout').textContent = timeLabel(point.t) + ' · ' + point.l.toFixed(2);
    if (stroke) { stroke.push(point); paint(); }
    else if (drag !== null) {
      const points = activePoints(), gap = doc.seconds / 4000;
      const low = drag ? points[drag - 1].t + gap : 0, high = drag < points.length - 1 ? points[drag + 1].t - gap : doc.seconds;
      points[drag] = {t: Math.min(high, Math.max(low, point.t)), l: point.l};
      paint();
    }
  });
  function release() {
    if (stroke) commitStroke();
    if (drag !== null) persistDraft();
    drag = null;
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => { $('readout').textContent = ''; });
  canvas.addEventListener('dblclick', event => { if (doc && mode === 'point') removePoint(hit(event)); });
  canvas.addEventListener('contextmenu', event => {
    if (!doc || mode !== 'point') return;
    event.preventDefault();
    removePoint(hit(event));
  });
  new ResizeObserver(paint).observe(canvas);

  function setMode(next) {
    mode = next;
    $('mode-pen').setAttribute('aria-pressed', String(next === 'pen'));
    $('mode-point').setAttribute('aria-pressed', String(next === 'point'));
    paint();
  }
  function renderChips() {
    const chips = $('chips');
    chips.replaceChildren();
    const keys = [['whole', '整体', Boolean(doc.wholeLayer)], ...doc.layers.map(layer => [layer.id, labelOf(layer.id), layer.placed])];
    if (!keys.some(([key]) => key === active)) active = 'whole';
    for (const [key, label, placed] of keys) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', String(key === active));
      chip.dataset.curve = key;
      chip.style.setProperty('--c', colorOf(key));
      // The chip shows the same line style as the curve, so it works as the legend.
      const svg = 'http://www.w3.org/2000/svg';
      const sample = document.createElementNS(svg, 'svg'), line = document.createElementNS(svg, 'line');
      sample.setAttribute('class', 'sample');
      sample.setAttribute('viewBox', '0 0 30 10');
      sample.setAttribute('aria-hidden', 'true');
      line.setAttribute('x1', '1'); line.setAttribute('x2', '29');
      line.setAttribute('y1', '5'); line.setAttribute('y2', '5');
      line.setAttribute('stroke-width', key === active ? '3.5' : '2');
      if (dashOf(key).length) line.setAttribute('stroke-dasharray', dashOf(key).join(' '));
      sample.append(line);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = label;
      chip.append(sample, name);
      const layer = key === 'whole' ? doc.wholeLayer : doc.layers.find(item => item.id === key);
      const tag = (text, kind) => {
        const mark = document.createElement('span');
        mark.className = kind;
        mark.textContent = text;
        chip.append(mark);
      };
      if (layer && layer.proposed) tag('AI 提议', 'placed proposed');
      if (placed && checkText(layer)) tag('未经选样', 'placed unverified');
      else if (placed) tag('已选料', 'placed');
      chip.onclick = () => { active = key; renderChips(); paint(); };
      chips.append(chip);
    }
    const layer = doc.layers.find(item => item.id === active);
    $('layer-fields').hidden = !layer;
    if (layer) {
      $('layer-role').value = layer.role;
      $('layer-notes').value = layer.notes;
      $('remove-layer').disabled = layer.placed;
      $('remove-layer').title = layer.placed ? '这一层已经选好素材，不能删除' : '';
    }
    const checked = active === 'whole' ? doc.wholeLayer : layer;
    const words = checked && checked.placed ? checkText(checked) : '';
    const note = active === 'whole' ? words.replace('这一层', '整个声音') : words;
    $('layer-check').hidden = !note;
    $('layer-check').textContent = note;
    $('sum').disabled = !doc.layers.length;
  }
  function renderDoc() {
    $('welcome').hidden = Boolean(doc);
    $('editor').hidden = !doc;
    if (!doc) return;
    $('name').value = doc.name;
    $('name').disabled = !doc.isNew;
    $('seconds').value = String(Math.round(doc.seconds * 1000) / 1000);
    $('brief').value = doc.brief;
    $('skill').value = doc.skill;
    $('request').hidden = !doc.request;
    $('request').textContent = doc.request ? 'AI 的请求：' + doc.request : '';
    const stage = $('stage');
    stage.className = 'badge' + (doc.stage === 'awaiting_designer' ? ' waiting' : doc.stage === 'confirmed' ? ' confirmed' : '');
    stage.textContent = doc.isNew ? '新草图' : stageLabel(doc.stage);
    $('revision').textContent = doc.isNew ? '尚未保存' : '第 ' + doc.base + ' 版';
    $('reload').disabled = doc.isNew;
    renderChips();
    paint();
  }
  function stageLabel(stage) {
    return stage === 'awaiting_designer' ? '等你绘制' : stage === 'confirmed' ? '已确认' : 'AI 自绘';
  }
  function renderList() {
    const list = $('list');
    list.replaceChildren();
    for (const key of Object.keys(draftStorage || {}).filter(key => key.startsWith(draftPrefix))) {
      if (key === draftKey) continue;
      const raw = draftStorage.getItem(key);
      let draft;
      try { draft = JSON.parse(raw); } catch { continue; }
      if (!draft?.doc) continue;
      const row = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.textContent = (draft.doc.name || '未命名草图') + ' · 继续本机草稿';
      const about = document.createElement('span');
      about.className = 'about';
      about.textContent = [draft.updated ? new Date(draft.updated).toLocaleString() : '', draft.doc.brief]
        .filter(Boolean).join(' · ');
      button.append(about);
      function restore() {
        if (busy || !leaving()) return;
        const latest = draftStorage.getItem(key);
        if (!latest) return renderList();
        const saved = JSON.parse(latest);
        clearDraft();
        doc = saved.doc; active = saved.active;
        dirty = recoverable = true; undoStack = []; staleRevision = 0;
        renderDoc(); setMode(saved.mode); renderList(); say('已恢复，可继续绘制。');
        persistDraft();
        if (recoverable && draftStorage.getItem(key) === latest) draftStorage.removeItem(key);
        renderList();
      }
      button.onclick = () => {
        if (navigator.locks) navigator.locks.request(key, {ifAvailable:true}, lock => {
          if (lock) restore();
          else say('这份草图正在另一个窗口编辑。');
        }).catch(error => say(explain(error), true));
        else restore();
      };
      row.append(button); list.append(row);
    }
    $('empty').hidden = projects.length > 0 || list.childElementCount > 0;
    const order = {awaiting_designer: 0, confirmed: 1};
    for (const item of projects.slice().sort((a, b) => (order[a.stage] ?? 2) - (order[b.stage] ?? 2) || a.name.localeCompare(b.name, 'zh'))) {
      const row = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.dataset.project = item.name;
      if (doc && !doc.isNew && doc.name === item.name) button.setAttribute('aria-current', 'true');
      const head = document.createElement('span'), title = document.createElement('span'), badge = document.createElement('span');
      head.className = 'row'; title.className = 'title'; title.textContent = item.name;
      badge.className = 'badge' + (item.stage === 'awaiting_designer' ? ' waiting' : item.stage === 'confirmed' ? ' confirmed' : '');
      badge.textContent = stageLabel(item.stage);
      head.append(title, badge);
      const about = document.createElement('span');
      about.className = 'about';
      about.textContent = item.brief;
      button.append(head, about);
      button.onclick = () => open(item.name);
      row.append(button);
      list.append(row);
    }
  }

  // ---- service calls -----------------------------------------------------
  function leaving() {
    return !dirty || window.confirm('要放弃当前草图未保存的修改并继续吗？');
  }
  async function refresh() {
    if (busy || refreshing || document.hidden || window.VenusHarken.visible === false) return;
    refreshing = true;
    try {
      projects = (await call('project.list', {})).projects;
      if (busy) return;
      renderList();
      const mine = doc && !doc.isNew && projects.find(item => item.name === doc.name);
      if (mine && mine.revision !== doc.base) {
        if (!dirty) {
          const previous = doc;
          const next = await call('project.read', {name:doc.name});
          if (!busy && !dirty && doc === previous) {
            showProject(next); say('这份草图有了新版本，已为你更新。');
          }
        }
        else if (staleRevision !== mine.revision) {
          staleRevision = mine.revision;
          say('这份草图有了更新的版本（第 ' + mine.revision + ' 版）。保存前请先「重新载入」。', true);
        }
      }
    } catch (error) { say(explain(error), true); }
    finally { refreshing = false; }
  }
  function showProject(project) {
    clearDraft();
    doc = fromProject(project);
    active = 'whole'; dirty = false; undoStack = []; staleRevision = 0;
    renderDoc(); renderList();
  }
  async function open(name) {
    if (busy || !leaving()) return;
    busy = true;
    $('editor').inert = true;
    try { showProject(await call('project.read', {name})); say(''); } catch (error) { say(explain(error), true); }
    $('editor').inert = false;
    busy = false;
  }
  async function submit(confirm) {
    if (busy) return;
    let built;
    try { built = build(); } catch (error) { return say(error.message, true); }
    busy = true;
    $('editor').inert = true;
    for (const id of ['save', 'confirm']) $(id).disabled = true;
    try {
      const args = {name: built.name, base_revision: doc.isNew ? 0 : doc.base, brief: built.brief,
                    duration_frames: built.frames, design: built.design, confirm};
      if (doc.isNew) args.sample_rate = doc.rate;
      const keep = active;
      doc = fromProject(await call('design.submit', args));
      clearDraft();
      active = keep; dirty = false; undoStack = []; staleRevision = 0;
      renderDoc();
      say(confirm ? '已确认。AI 现在可以按这份草图选样（第 ' + doc.base + ' 版）。' : '草稿已保存（第 ' + doc.base + ' 版）。确认之前 AI 不会开始选样。');
      projects = (await call('project.list', {})).projects;
      renderList();
    } catch (error) { say(explain(error), true); }
    for (const id of ['save', 'confirm']) $(id).disabled = false;
    $('editor').inert = false;
    busy = false;
  }

  // ---- controls ----------------------------------------------------------
  $('new').onclick = () => {
    if (busy || !leaving()) return;
    clearDraft();
    doc = blank(); active = 'whole'; dirty = false; undoStack = [];
    renderDoc(); renderList(); say('');
    $('name').focus();
  };
  $('mode-pen').onclick = () => setMode('pen');
  $('mode-point').onclick = () => setMode('point');
  $('undo').onclick = undo;
  $('clear').onclick = () => { if (activePoints().length) { remember(); setActivePoints([]); paint(); } };
  $('sum').onclick = () => {
    const total = sumLayers();
    if (!total) return say('分层还没有画，无法合成整体。', true);
    remember();
    doc.whole = total; active = 'whole';
    renderChips(); paint(); say('');
  };
  $('add-layer').onclick = () => {
    remember();
    let number = doc.layers.length + 1;
    while (doc.layers.some(layer => layer.id === 'layer' + number)) number++;
    doc.layers.push({id: 'layer' + number, role: '', notes: '', search_terms: [], points: [], placed: false});
    active = 'layer' + number;
    renderChips(); paint();
    $('layer-role').focus();
  };
  $('remove-layer').onclick = () => {
    remember();
    doc.layers = doc.layers.filter(layer => layer.id !== active);
    active = 'whole';
    renderChips(); paint();
  };
  $('layer-role').oninput = event => {
    const layer = doc.layers.find(item => item.id === active);
    if (!layer) return;
    layer.role = event.target.value; touched(); adopt(layer);
    const chip = document.querySelector('#chips [data-curve="' + active + '"]');
    if (chip) chip.querySelector('.name').textContent = labelOf(active);
    paint();
  };
  $('layer-notes').oninput = event => {
    const layer = doc.layers.find(item => item.id === active);
    if (layer) { layer.notes = event.target.value; touched(); adopt(layer); }
  };
  for (const id of ['name', 'brief', 'skill']) $(id).addEventListener('input', () => {
    if (doc) { doc[id] = $(id).value; touched(); }
  });
  $('seconds').onchange = event => {
    const seconds = Number(event.target.value);
    if (!(seconds >= .05 && seconds <= 120)) { event.target.value = String(doc.seconds); return say('时长要在 0.05 到 120 秒之间。', true); }
    remember();
    doc.seconds = seconds;
    doc.whole = clipToLength(doc.whole, seconds);
    for (const layer of doc.layers) layer.points = clipToLength(layer.points, seconds);
    paint(); say('');
  };
  $('save').onclick = () => submit(false);
  $('confirm').onclick = () => submit(true);
  $('reload').onclick = () => { if (doc && !doc.isNew) open(doc.name); };
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && doc && !/^(INPUT|TEXTAREA)$/.test(event.target.tagName)) {
      event.preventDefault();
      undo();
    }
  });
  window.addEventListener('beforeunload', event => { if (dirty && !recoverable) event.preventDefault(); });
  window.addEventListener('storage', event => {
    if (event.key?.startsWith(draftPrefix)) renderList();
  });

  if (!window.VenusHarken || !window.VenusHarken.soundDesign) {
    say('请从 Venus 工作台的「工具 → 编辑 → 声音设计草图」打开此页。', true);
    return;
  }
  renderList();
  refresh();
  listTimer = setInterval(refresh, 4000);
  window.addEventListener('workspace-tool-visibility', refresh);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pagehide', () => clearInterval(listTimer));
})();
