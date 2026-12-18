(function () {
  'use strict';
  const byId = id => document.getElementById('node-align-' + id);
  const messages = {
    selectOneReferenceEvent: '请在 Nuendo 中只选一个参考音频 Event。',
    selectTargetEvents: '请回到 Nuendo 选择要移动的音频 Event。',
    chooseReferencePoint: '请先在参考波形上选一个点。',
    referenceNotReady: '请先记录参考，等待波形读取完成。',
    referenceSourceChanged: '参考素材或裁剪范围已改变，请重新记录。',
    referencePcmChanged: '参考音频内容已改变，请重新记录并选点。',
    eventLeaseExpired: '工程或窗口已切换，请重新记录参考。',
    targetMovedSincePlan: '目标位置在操作期间发生变化，已停止后续移动。',
    referenceMovedSincePlan: '参考位置在操作期间发生变化，请重新点击对齐。',
    stopTransportBeforeAlignment: '请先停止播放或录音，再执行对齐。',
    unsupportedHostFormat: '当前宿主素材格式尚未接通。',
    eventUnavailable: '参考或目标 Event 已不存在，请重新选择。',
    moveCommandFailed: 'Nuendo 未接受移动命令，已停止后续移动。',
    editorStateRestoreFailed: '位置已核对，但原选择或光标未能完整恢复。',
    eventLeaseLimit: '当前选择超过可处理数量，请分批对齐。',
    backendDraining: '音频计算程序正在更新，请稍后重试。',
    transportTimeout: '音频计算响应超时，请重试当前操作。',
    emptyAudioEvent: '参考 Event 没有可读取的音频。',
    noSelectableFrame: '参考有效区间没有可选采样点。',
    backendExecutableMissing: '音频计算后端尚未安装。请先运行 AudioCompute/build-test.ps1，再运行 AudioCompute/install.ps1。',
    backendVersionNotConfigured: '音频计算后端尚未配置。',
    transportLost: '音频计算程序已断开，可重新记录；已选参考点不会被自动移动。',
    sessionJobLimit: '音频计算的任务名额被占用。请关闭并重新打开面板；若仍出现，需要重启音频计算程序。',
    globalJobLimit: '音频计算程序正忙，请稍后重试。',
    setTimeNode: '请先读取光标位置，或输入时间线节点的工程时间。',
    invalidTimeNode: '时间线节点必须是不小于 0 的工程秒数。',
    cursorUnavailable: '未能读取 Nuendo 光标位置。',
    moveBeforeProjectStart: '按当前设置会有 Event 被移到工程起点之前，未执行任何移动。可改用开头对齐，或把节点后移。',
    invalidMovePosition: '请输入有效的秒数。',
    invalidTargetAnchor: '目标的对齐位置无效，未执行任何移动。',
    cancelled: '操作已取消。',
    toolBusy: '当前操作尚未完成。'
  };
  // destination: where the node comes from; anchor: which end of each target lands on it.
  let destination = 'reference', anchor = 'start';
  const detailReasons = { sessionJobLimit: '计算任务名额被占用，重新打开面板可恢复', globalJobLimit: '计算程序正忙' };
  let viewStart = 0, viewEnd = 1, mode = 'manual', showRms = false, showFlux = false, detailWave = null, detailTimer = null, detailPending = false, waveIncoming = false, viewVersion = 0;
  // Survives the page, so the next page can release analysis jobs and leases this one could not.
  const handleStore = {
    ready: window.venusPanelSettings?.ready,
    get: () => panelSettings.getItem('venus_node_align_handles'),
    set: value => panelSettings.setItem('venus_node_align_handles', value)
  };
  const controller = new NodeAlignment.Controller(callIPC, event => {
    if (event.phase === 'reading' || event.phase === 'checking') status((event.phase === 'reading' ? '读取参考音频' : '核对参考音频') + ' ' + Math.round(event.progress * 100) + '%…');
    if (event.phase === 'detecting') status('检测目标的' + anchorName(anchor) + ' ' + event.index + '/' + event.count + '：' + event.name);
    if (event.phase === 'moving') status('对齐 ' + event.index + '/' + event.count + '：' + event.name);
    if (event.phase === 'cancelling') status('正在取消；已经完成的移动仍保留。');
    if (event.phase === 'ready') {
      detailWave = null; detailPending = false; byId('loading').hidden = true; clearTimeout(detailTimer); ++viewVersion;
      viewStart = event.reference.properties.sourceStartFrame;
      viewEnd = event.reference.properties.sourceEndFrame;
      status('参考已记录。可手动选点、切换峰值／瞬态自动选点，或直接用 Event 开头／结尾。', 'ok');
    }
    render();
  }, undefined, handleStore);
  function status(text, kind = '') {
    const element = byId('status'); element.textContent = text; element.className = 'tc2-status ' + kind;
  }
  const edgeName = edge => edge === 'end' ? '结尾' : '开头';
  const anchorName = name => ({ start: '开头', end: '结尾', onsets: '瞬态', peaks: '峰值' })[name];
  // Transients and peaks are found by reading each target's audio when aligning.
  const detectsTargets = () => anchor === 'onsets' || anchor === 'peaks';
  const groupEdgeName = () => anchor === 'end' ? '最晚的结尾' : '最早的' + anchorName(anchor);
  const skipReasons = { noCandidate: '没有检测到', emptyAudioEvent: '没有可读取的音频' };
  function skippedText(report) {
    if (!report.skipped.length) return '';
    const names = report.skipped.slice(0, 5).map(item => item.name + '（' + (item.reason === 'noCandidate' ? '没有检测到' + anchorName(report.anchor) : skipReasons[item.reason] || item.reason) + '）');
    return ' 未移动 ' + report.skipped.length + ' 个：' + names.join('、') + (report.skipped.length > 5 ? ' 等' : '') + '。';
  }
  const clock = seconds => {
    const ms = Math.round(seconds * 1000);
    return Math.floor(ms / 60000) + ':' + String(Math.floor(ms % 60000 / 1000)).padStart(2, '0') + '.' + String(ms % 1000).padStart(3, '0');
  };
  const keepsLayout = () => document.querySelector('input[name="node-align-layout"]:checked').value === 'group';
  // Project time of the node currently in use, or null while it is not set.
  function nodeSeconds() {
    if (destination === 'timeline') return controller.timeNode;
    const reference = controller.reference;
    return reference && reference.node !== null ? NodeAlignment.nodeTime(reference.properties, reference.node) : null;
  }
  function nextStepHint() {
    const reference = controller.reference;
    if (destination === 'timeline') return controller.timeNode === null
      ? ['把 Nuendo 光标放到要对齐的时间，然后点击「读取光标位置」。', '']
      : ['时间线节点已就绪。回 Nuendo 选择目标，再点击对齐。', 'ok'];
    if (!reference) return ['先选一个参考音频 Event。', ''];
    return reference.node === null ? ['请在参考波形上选一个点，或直接用 Event 开头／结尾。', ''] : ['已选节点。回 Nuendo 选择目标，再点击对齐。', 'ok'];
  }
  function describeError(error) { return messages[error.message] || ('操作未完成：' + error.message); }
  async function run(fn) {
    try { const pending = fn(); render(); await pending; }
    catch (error) { status(describeError(error), error.cancelled ? '' : 'err'); }
    finally { render(); }
  }
  let plotView = 'wave', lastSpectrogram, melBitmap;
  function buildMelBitmap(tile) {
    const bitmap = document.createElement('canvas');
    bitmap.width = tile.columns; bitmap.height = tile.rows;
    const ctx = bitmap.getContext('2d'), image = ctx.createImageData(bitmap.width, bitmap.height);
    const stops = [[5,4,12],[38,13,63],[98,27,104],[178,52,90],[238,108,47],[253,196,81],[255,245,173]];
    const palette = Array.from({ length: 256 }, (_, level) => {
      const index = level / 255 * (stops.length - 1), left = Math.min(Math.floor(index), stops.length - 2);
      return stops[left].map((v, c) => Math.round(v + (stops[left + 1][c] - v) * (index - left)));
    });
    for (let x = 0; x < tile.columns; ++x) for (let row = 0; row < tile.rows; ++row) {
      const source = (x * tile.rows + row) * 2;
      const rgb = palette[parseInt(tile.hex.slice(source, source + 2), 16)];
      const out = ((tile.rows - 1 - row) * tile.columns + x) * 4;
      image.data[out] = rgb[0]; image.data[out + 1] = rgb[1]; image.data[out + 2] = rgb[2]; image.data[out + 3] = 255;
    }
    ctx.putImageData(image, 0, 0); return bitmap;
  }
  function drawMel(reference, ctx, w, h) {
    const tile = reference.spectrogram, plot = h - 21;
    ctx.fillStyle = '#090910'; ctx.fillRect(0, 0, w, h);
    ctx.font = '11px sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = '#ccd0dc';
    if (!tile) { ctx.fillText('频谱图暂不可用', 10, h / 2); return; }
    if (lastSpectrogram !== tile) { melBitmap = buildMelBitmap(tile); lastSpectrogram = tile; }
    const from = (viewStart - tile.origin) / tile.columnFrames, span = (viewEnd - viewStart) / tile.columnFrames;
    ctx.drawImage(melBitmap, from, 0, span, tile.rows, 0, 0, w, plot);
    const minMel = Math.log1p(tile.minHz / 700), maxMel = Math.log1p(tile.maxHz / 700);
    let lastY = -30;
    for (const hz of [tile.maxHz, 10000, 5000, 2000, 1000, 500, 200, 100, tile.minHz]) {
      if (hz > tile.maxHz || hz < tile.minHz) continue;
      const y = Math.max(11, Math.min(plot - 2, plot * (maxMel - Math.log1p(hz / 700)) / (maxMel - minMel) + 4));
      if (y - lastY < 12 || (hz !== tile.minHz && plot - 2 - y < 12)) continue;
      const endpoint = hz === tile.maxHz || hz === tile.minHz;
      const text = hz >= 1000 ? Number((hz / 1000).toFixed(2)) + (endpoint ? ' kHz' : 'k')
        : Math.round(hz) + (endpoint ? ' Hz' : '');
      ctx.fillStyle = 'rgba(9,9,16,.74)'; ctx.fillRect(0, y - 10, ctx.measureText(text).width + 7, 12);
      ctx.fillStyle = '#ded8e6'; ctx.fillText(text, 3, y); lastY = y;
    }
    const p = reference.properties;
    const start = (viewStart - p.sourceStartFrame) / p.sampleRate, duration = (viewEnd - viewStart) / p.sampleRate;
    const step0 = duration / Math.max(2, Math.floor(w / 80));
    const scale = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 5, 10].find(n => n * scale >= step0) * scale;
    for (let i = Math.ceil(start / step); i * step < start + duration; ++i) {
      const t = i * step, x = (t - start) / duration * w;
      const label = t.toFixed(Math.min(7, Math.max(0, -Math.floor(Math.log10(step))))) + ' s';
      if (x + ctx.measureText(label).width + 4 > w) continue;
      ctx.fillRect(x, plot, 1, 3); ctx.fillText(label, x + 3, h - 4);
    }
  }
  function render() {
    const reference = controller.reference, timeline = destination === 'timeline', time = nodeSeconds();
    byId('ref-pane').hidden = timeline; byId('point-step').hidden = timeline; byId('time-pane').hidden = !timeline;
    byId('target-num').textContent = timeline ? '2' : '3';
    byId('remember').disabled = controller.busy;
    byId('capture').disabled = byId('time').disabled = controller.busy;
    byId('edge-start').disabled = byId('edge-end').disabled = controller.busy || !reference;
    for (const group of ['dest', 'anchor']) byId(group).querySelectorAll('input').forEach(input => { input.disabled = controller.busy; });
    byId('align').disabled = controller.busy || time === null;
    byId('cancel').disabled = !controller.busy;
    byId('point').disabled = controller.busy || !reference;
    byId('mode').querySelectorAll('input').forEach(input => { input.disabled = controller.busy; });
    byId('rms').setAttribute('aria-pressed', String(showRms));
    byId('flux').setAttribute('aria-pressed', String(showFlux));
    byId('reference').textContent = reference ? reference.name : '尚未记录参考';

    byId('detail').textContent = reference
      ? (reference.properties.lengthSeconds.toFixed(3) + ' 秒 · ' + reference.properties.channels + ' 声道 · ' + (reference.properties.sampleRate / 1000) + ' kHz' + (reference.truncated ? ' · 峰值／瞬态候选仅显示部分' : '')) : '在 Nuendo 中选一个音频 Event，然后记录';
    if (reference && reference.node !== null) {
      const edge = NodeAlignment.edgeOf(reference.properties, reference.node);
      byId('point').value = ((reference.node - reference.properties.sourceStartFrame) / reference.properties.sampleRate).toFixed(6);
      byId('target-time').textContent = '参考节点：' + (edge ? 'Event ' + edgeName(edge) + ' · ' : '') + '工程 ' + NodeAlignment.nodeTime(reference.properties, reference.node).toFixed(6) + ' 秒';
    } else {
      byId('point').value = '';
      byId('target-time').textContent = '尚未选点';
    }
    // Lets the stylesheet highlight the step the user is currently on.
    byId('time').value = controller.timeNode === null ? '' : controller.timeNode.toFixed(6);
    byId('time-readout').textContent = controller.timeNode === null ? '尚未设置'
      : '时间线节点：工程 ' + controller.timeNode.toFixed(6) + ' 秒（' + clock(controller.timeNode) + '）';
    byId('individual-hint').textContent = '每个目标' + (detectsTargets() ? '自己最强的' : '的') + anchorName(anchor) + '都对齐到节点';
    byId('group-hint').textContent = '保持相对布局，以' + groupEdgeName() + '对齐节点';
    byId('summary').textContent = time === null ? ''
      : '执行后：' + (keepsLayout() ? '选中的 Event 保持相对布局，' + groupEdgeName() : '每个选中 Event 的' + anchorName(anchor))
        + '落在工程 ' + time.toFixed(6) + ' 秒' + (timeline ? '（时间线节点）。' : '（参考节点；参考 Event 若被移动，以执行时的位置为准）。')
        + (detectsTargets() ? '对齐时会先读取每个目标的音频并检测' + anchorName(anchor) + '，全部检测完才开始移动；没有检测到的目标不移动。' : '');
    byId('card').dataset.stage = timeline ? (time === null ? 'reference' : 'target')
      : !reference ? 'reference' : reference.node === null ? 'point' : 'target';
    draw();
  }
  // The stored waveform held in the page; the coarse overview only stands in when it could not be fetched.
  const localWave = reference => reference.fine || reference.wave;
  // The requested tile for the current view, once it has arrived and while the view stays inside it.
  function viewDetail() {
    const wave = detailWave;
    return wave && wave.origin <= viewStart && wave.origin + wave.bins.length / wave.channels * wave.binFrames >= viewEnd ? wave : null;
  }
  // Local data draws every view at once; a requested tile replaces it only where it is finer.
  function displayWave(reference) {
    const local = localWave(reference), detail = viewDetail();
    return detail && detail.binFrames < local.binFrames ? detail : local;
  }
  // One channel of a tile. A bin is [minimum, maximum, sampleCount, minimumFrame, maximumFrame].
  function drawWave(ctx, wave, channel, middle, scale, x, width, provisional) {
    const total = wave.bins.length / wave.channels, bins = [];
    const from = Math.max(0, Math.floor((viewStart - wave.origin) / wave.binFrames) - 1);
    const to = Math.min(total - 1, Math.ceil((viewEnd - wave.origin) / wave.binFrames) + 1);
    for (let index = from; index <= to; ++index) {
      const bin = wave.bins[index * wave.channels + channel];
      if (bin && bin[2]) bins.push({ frame: wave.origin + index * wave.binFrames, low: bin[0], high: bin[1], lowFrame: bin[3], highFrame: bin[4] });
    }
    if (!bins.length) return;
    const y = value => middle - Math.min(1, Math.max(-1, value)) * scale;
    const pixelsPerBin = wave.binFrames / (viewEnd - viewStart) * width;
    ctx.fillStyle = ctx.strokeStyle = '#57bce8';
    if (wave.binFrames <= 2 || wave.binFrames <= 8 && pixelsPerBin > 1.5) {
      // A two-frame bin keeps both of its samples as minimum and maximum, so every sample is known.
      // Bins of a few frames are joined through their two real extreme samples, which follows the
      // sound closely and turns into the exact trace without a jump once that arrives.
      const points = [];
      for (const bin of bins) {
        if (bin.lowFrame === bin.highFrame) points.push([bin.lowFrame, bin.low]);
        else if (bin.lowFrame < bin.highFrame) points.push([bin.lowFrame, bin.low], [bin.highFrame, bin.high]);
        else points.push([bin.highFrame, bin.high], [bin.lowFrame, bin.low]);
      }
      ctx.lineWidth = 1.25; ctx.lineJoin = 'round'; ctx.beginPath();
      points.forEach((point, index) => { if (index) ctx.lineTo(x(point[0]), y(point[1])); else ctx.moveTo(x(point[0]), y(point[1])); });
      ctx.stroke(); ctx.lineWidth = 1;
      // Mark the individual samples once they are far enough apart to tell them from the line.
      if (wave.binFrames <= 2 && width / (viewEnd - viewStart) >= 6) for (const point of points) { ctx.beginPath(); ctx.arc(x(point[0]), y(point[1]), 2, 0, 2 * Math.PI); ctx.fill(); }
      return;
    }
    if (pixelsPerBin > 1.5) {
      // The data is coarser than the screen: join bin centres into one continuous minimum/maximum
      // band. Drawing each bin as its own box would show the bin grid instead of the sound.
      const centre = bin => x(bin.frame + wave.binFrames / 2), alpha = ctx.globalAlpha;
      // Very wide bins are only a placeholder while finer data is on its way: keep them faint.
      if (provisional && pixelsPerBin > 4) ctx.globalAlpha = alpha * .3;
      ctx.beginPath();
      bins.forEach((bin, index) => { if (index) ctx.lineTo(centre(bin), y(bin.high)); else ctx.moveTo(centre(bin), y(bin.high)); });
      for (let index = bins.length - 1; index >= 0; --index) ctx.lineTo(centre(bins[index]), y(bins[index].low));
      ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.globalAlpha = alpha;
      return;
    }
    // At least one bin per pixel: one minimum/maximum column per pixel, each stretched to
    // meet the previous one so the trace never breaks between columns.
    const columns = Math.ceil(width), low = new Float32Array(columns).fill(Infinity), high = new Float32Array(columns).fill(-Infinity);
    for (const bin of bins) {
      const first = Math.floor(x(bin.frame)), last = Math.max(first, Math.ceil(x(bin.frame + wave.binFrames)) - 1);
      if (last < 0 || first >= columns) continue;
      for (let column = Math.max(0, first); column <= Math.min(columns - 1, last); ++column) {
        if (bin.low < low[column]) low[column] = bin.low;
        if (bin.high > high[column]) high[column] = bin.high;
      }
    }
    let previous = null;
    for (let column = 0; column < columns; ++column) {
      if (high[column] < low[column]) { previous = null; continue; }
      let top = y(high[column]), bottom = y(low[column]);
      if (previous) { if (top > previous[1]) top = previous[1]; if (bottom < previous[0]) bottom = previous[0]; }
      ctx.fillRect(column, top, 1, Math.max(1, bottom - top));
      previous = [y(high[column]), y(low[column])];
    }
  }
  function draw() {
    if (byId('point-step').hidden) return;
    const canvas = byId('wave'), ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, canvas.clientWidth), height = canvas.clientHeight || 160;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); }
    const ctx = canvas.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = '#10151d'; ctx.fillRect(0, 0, width, height);
    const reference = controller.reference;

    if (!reference || !reference.wave) { ctx.fillStyle = '#8c98aa'; ctx.font = '12px sans-serif'; ctx.fillText('记住选中的 Event 后显示音频', 14, height / 2); return; }
    const wave = displayWave(reference), detail = viewDetail(), curves = detail || reference, channels = wave.channels, channelHeight = height / channels;
    const x = frame => (frame - viewStart) / (viewEnd - viewStart) * width;
    if (plotView === 'mel') drawMel(reference, ctx, width, height);
    else {
      for (let channel = 0; channel < channels; ++channel) {
        const middle = (channel + .5) * channelHeight;
        ctx.strokeStyle = '#283344'; ctx.beginPath(); ctx.moveTo(0, middle); ctx.lineTo(width, middle); ctx.stroke();
        ctx.globalAlpha = showRms || showFlux ? .45 : 1;
        drawWave(ctx, wave, channel, middle, channelHeight * .44, x, width, detailPending && waveIncoming);
        ctx.globalAlpha = 1;
        const rms = curves.rms || reference.rms;
        if (showRms && rms) {
          ctx.strokeStyle = '#62dfb0'; ctx.lineWidth = 2;
          for (const sign of [-1, 1]) {
            ctx.beginPath(); let first = true;
            for (const point of rms.points) {
              const y = middle + sign * Math.min(1, point[1]) * channelHeight * .44;
              if (first) { ctx.moveTo(x(point[0]), y); first = false; } else ctx.lineTo(x(point[0]), y);
            }
            ctx.stroke();
          }
          ctx.lineWidth = 1;
        }
        const flux = curves.flux || reference.flux;
        if (showFlux && flux) {
          ctx.strokeStyle = '#ffad66'; ctx.lineWidth = 2; ctx.beginPath(); let first = true;
          for (const point of flux.points) {
            const y = (channel + 1) * channelHeight - 4 - Math.min(1, Math.max(0, point[1])) * (channelHeight - 8);
            if (first) { ctx.moveTo(x(point[0]), y); first = false; } else ctx.lineTo(x(point[0]), y);
          }
          ctx.stroke(); ctx.lineWidth = 1;
        }
      }
    }
    if (mode !== 'manual') {
      ctx.strokeStyle = mode === 'peaks' ? '#e5b963' : '#bd8ef1'; ctx.globalAlpha = .55;
      for (const point of reference[mode] || []) if (point[0] >= viewStart && point[0] <= viewEnd) { ctx.beginPath(); ctx.moveTo(x(point[0]), 0); ctx.lineTo(x(point[0]), height); ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    if (reference.node !== null && reference.node >= viewStart && reference.node <= viewEnd) {
      // Keep a node on the Event boundary fully visible instead of half outside the canvas.
      const nodeX = Math.min(width - 1, Math.max(1, x(reference.node)));
      ctx.strokeStyle = '#ff6b75'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(nodeX, 0); ctx.lineTo(nodeX, height); ctx.stroke(); ctx.lineWidth = 1;
    }
    if (plotView === 'mel') {
      byId('range').textContent = ((viewStart - reference.properties.sourceStartFrame) / reference.properties.sampleRate).toFixed(3) + ' — ' +
        ((viewEnd - reference.properties.sourceStartFrame) / reference.properties.sampleRate).toFixed(3) + ' 秒';
      return;
    }
    const rms = curves.rms || reference.rms;
    const pixelsPerBin = wave.binFrames / (viewEnd - viewStart) * width;
    byId('range').textContent = ((viewStart - reference.properties.sourceStartFrame) / reference.properties.sampleRate).toFixed(3) + ' — ' + ((viewEnd - reference.properties.sourceStartFrame) / reference.properties.sampleRate).toFixed(3) + ' 秒 · 每格 ' + wave.binFrames + ' 采样帧' + (wave.binFrames === 1 ? '（逐采样）' : wave.binFrames === 2 ? '（两个采样均保留）' : '')
      + (detailPending ? ''
        : detail && detail.detailError ? ' · 更细的波形暂时读不到（' + (detailReasons[detail.detailError] || (messages[detail.detailError] || detail.detailError).replace(/。$/, '')) + '），按现有数据连续显示'
        : wave.binFrames > 2 && pixelsPerBin > 3 ? ' · 已到现有数据精度，' + (wave.binFrames <= 8 ? '连线经过每格最高与最低采样' : '按连续包络显示') : '')
      + (reference.fine ? '' : ' · 细波形未能预先取到，缩放时会先显示粗略包络')
      + (showRms && rms ? ' · RMS ' + (rms.windowFrames / reference.properties.sampleRate * 1000).toFixed(1) + ' ms（声道能量合并）' : '')
      + (showFlux ? ' · 橙色：谱变化（全段统一归一化）' : '');
  }
  function refreshDetail() {
    const version = ++viewVersion; clearTimeout(detailTimer);
    const reference = controller.reference, pixels = Math.ceil(byId('wave').clientWidth), frames = viewEnd - viewStart;
    let wanted = false; waveIncoming = false;
    if (plotView === 'wave' && reference && reference.wave) {
      const local = localWave(reference), properties = reference.properties, detail = viewDetail();
      // Ask the host only for what the local data cannot show: exact samples of a deep view, a
      // finer level than a missing local copy, or the curves of a zoomed view.
      waveIncoming = !(detail && detail.binFrames <= 2) && local.binFrames > 2 && local.binFrames * pixels > 2 * frames
        && (reference.baseBinFrames < local.binFrames || NodeAlignment.needsReread(reference.baseBinFrames, frames, pixels));
      wanted = waveIncoming || (showRms || showFlux) && frames < properties.sourceEndFrame - properties.sourceStartFrame;
    }
    detailPending = wanted; byId('loading').hidden = !wanted; draw();
    if (!wanted) return;
    detailTimer = setTimeout(async () => {
      try {
        const wave = await controller.waveform(viewStart, viewEnd, Math.ceil(byId('wave').clientWidth));
        if (version === viewVersion && wave) detailWave = wave;
      } catch (error) { if (version === viewVersion && !error.cancelled) status(describeError(error), 'err'); }
      if (version === viewVersion) { detailPending = false; byId('loading').hidden = true; draw(); }
    }, 60);
  }
  function autoSelect() {
    if (!controller.reference || mode === 'manual') return;
    const frame = controller.selectCandidate(mode);
    const name = mode === 'peaks' ? '峰值' : '瞬态';
    status(frame === null ? '未找到可吸附的' + name + '，可直接点击波形选点。' : '已自动选中' + name + '。点击波形可改选，Alt＋点击可跳过吸附。', frame === null ? '' : 'ok');
  }
  byId('remember').addEventListener('click', () => run(async () => { await controller.remember(); autoSelect(); }));
  byId('cancel').addEventListener('click', () => controller.cancel());
  byId('align').addEventListener('click', () => run(async () => {
    const group = keepsLayout();
    const report = await controller.align({ keepOffsets: group, anchor, destination });
    const skipped = skippedText(report);
    if (report.failed) status('已完成 ' + report.moved.length + ' 项；' + report.failed.name + '：' + (messages[report.failed.error] || report.failed.error) + (report.unknown ? '。当前项结果未知，请检查工程后再操作。' : '') + '；剩余 ' + report.remaining + ' 项未执行。' + skipped, 'err');
    else if (report.cancelled) status('已取消；此前完成 ' + report.moved.length + ' 项，剩余 ' + report.remaining + ' 项未执行。' + skipped);
    else if (!report.moved.length) status('没有移动任何 Event。' + skipped, 'err');
    else status('完成：' + report.moved.length + ' 个 Event 已' + (group ? '整组平移，' + groupEdgeName() : '对齐，' + anchorName(report.anchor))
      + '在工程 ' + report.time.toFixed(6) + ' 秒；位置已回读核对。可使用 Nuendo 原生 Undo 撤销。' + skipped, skipped ? '' : 'ok');
    if (typeof refreshProjectPanel === 'function') refreshProjectPanel();
  }));
  byId('mode').addEventListener('change', event => { mode = event.target.value; autoSelect(); render(); });
  byId('dest').addEventListener('change', event => { destination = event.target.value; status(...nextStepHint()); render(); });
  byId('anchor').addEventListener('change', event => { anchor = event.target.value; render(); });
  byId('layout').addEventListener('change', render);
  byId('capture').addEventListener('click', () => run(async () => {
    const seconds = await controller.captureCursor();
    status('时间线节点已设为工程 ' + seconds.toFixed(6) + ' 秒。回 Nuendo 选择目标，再点击对齐。', 'ok');
  }));
  byId('time').addEventListener('change', event => {
    try {
      if (!event.target.value.trim()) { controller.clearTimeNode(); status(...nextStepHint()); return; }
      const seconds = controller.setTimeNode(Number(event.target.value));
      status('时间线节点已设为工程 ' + seconds.toFixed(6) + ' 秒。回 Nuendo 选择目标，再点击对齐。', 'ok');
    } catch (error) { status(describeError(error), 'err'); render(); }
  });
  for (const edge of ['start', 'end']) byId('edge-' + edge).addEventListener('click', () => {
    try { controller.selectEdge(edge); status('节点已放在参考 Event 的' + edgeName(edge) + '。回 Nuendo 选择目标，再点击对齐。', 'ok'); }
    catch (error) { status(describeError(error), 'err'); }
  });
  byId('view').addEventListener('change', event => {
    plotView = event.target.value;
    byId('wave').setAttribute('aria-label', (plotView === 'mel' ? '梅尔频谱' : '参考音频波形') + '。点击选点，滚轮缩放，左右方向键微调一个采样。');
    byId('rms').disabled = byId('flux').disabled = plotView === 'mel';
    refreshDetail();
  });
  byId('rms').addEventListener('click', () => { showRms = !showRms; render(); refreshDetail(); });
  byId('flux').addEventListener('click', () => { showFlux = !showFlux; render(); refreshDetail(); });
  byId('point').addEventListener('change', event => {
    try {
      const seconds = Number(event.target.value); if (!event.target.value.trim() || !Number.isFinite(seconds)) throw new Error('invalidMovePosition');
      const p = controller.reference.properties, length = (p.sourceEndFrame - p.sourceStartFrame) / p.sampleRate;
      // 0 and the Event length mean the exact boundaries, which need not fall on whole source frames.
      if (seconds <= 0) controller.selectEdge('start');
      else if (seconds >= length - .5 / p.sampleRate) controller.selectEdge('end');
      else controller.select(p.sourceStartFrame + seconds * p.sampleRate);
    }
    catch (error) { status(describeError(error), 'err'); }
  });
  byId('wave').addEventListener('click', event => {
    if (!controller.reference || controller.busy) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const frame = viewStart + (event.clientX - rect.left) / rect.width * (viewEnd - viewStart);
    try { controller.nearest(frame, event.altKey ? 'manual' : mode, (viewEnd - viewStart) * 16 / rect.width); status('已选节点。回 Nuendo 选择目标，再点击对齐。', 'ok'); }
    catch (error) { status(describeError(error), 'err'); }
  });
  byId('wave').addEventListener('keydown', event => {
    if (!controller.reference || controller.reference.node === null || controller.busy || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); controller.select(controller.reference.node + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 100 : 1));
  });
  byId('wave').addEventListener('wheel', event => {
    if (!controller.reference || controller.busy) return;
    event.preventDefault(); const p = controller.reference.properties;
    const rect = event.currentTarget.getBoundingClientRect(), fraction = (event.clientX - rect.left) / rect.width;
    const anchor = viewStart + fraction * (viewEnd - viewStart);
    const span = Math.min(p.sourceEndFrame - p.sourceStartFrame, Math.max(32, (viewEnd - viewStart) * (event.deltaY < 0 ? .7 : 1.4)));
    viewStart = Math.max(p.sourceStartFrame, Math.min(p.sourceEndFrame - span, anchor - fraction * span)); viewEnd = viewStart + span; refreshDetail();
  }, { passive: false });
  byId('fit').addEventListener('click', () => { if (controller.reference) { viewStart = controller.reference.properties.sourceStartFrame; viewEnd = controller.reference.properties.sourceEndFrame; refreshDetail(); } });
  new ResizeObserver(draw).observe(byId('wave'));
  window.addEventListener('beforeunload', () => controller.cancel());
  // Release whatever a previously closed panel page still holds in the host and the compute backend.
  controller.reclaim();
  render();
})();
