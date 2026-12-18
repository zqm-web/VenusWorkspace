(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NodeAlignment = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const interrupted = () => Object.assign(new Error('cancelled'), { cancelled: true });
  function anchorTime(properties, frame) {
    if (!Number.isFinite(frame) || frame < properties.sourceStartFrame || frame >= properties.sourceEndFrame)
      throw new Error('anchorOutsideEvent');
    return properties.positionSeconds + (frame - properties.sourceStartFrame) / properties.sampleRate;
  }
  // Unlike anchorTime this accepts the exclusive source bound, so the Event end itself can be a node.
  // A view is reread from PCM only when it is short and the stored bins would be wider than two pixels.
  function needsReread(binFrames, frames, pixels) {
    return frames <= 65536 && binFrames > Math.max(1, 2 * frames / pixels);
  }
  function nodeTime(properties, frame) {
    if (!Number.isFinite(frame) || frame < properties.sourceStartFrame || frame > properties.sourceEndFrame)
      throw new Error('anchorOutsideEvent');
    return properties.positionSeconds + (frame - properties.sourceStartFrame) / properties.sampleRate;
  }
  function edgeOf(properties, frame) {
    return frame === properties.sourceStartFrame ? 'start' : frame === properties.sourceEndFrame ? 'end' : null;
  }
  // A target anchor is a distance from the Event start: 0 for its start, its length for its end.
  const targetAnchors = { start: () => 0, end: target => target.properties.lengthSeconds };
  // Anchors found by analysing each target's own audio rather than read from its bounds.
  const detectedAnchors = ['onsets', 'peaks'];
  // The strongest candidate inside the Event; the earliest one wins a tie.
  function strongest(points, properties) {
    let best = null;
    for (const point of points || []) {
      if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || point[0] < properties.sourceStartFrame || point[0] >= properties.sourceEndFrame) continue;
      if (!best || point[1] > best[1] || point[1] === best[1] && point[0] < best[0]) best = point;
    }
    return best;
  }
  function planAtTime(time, targets, keepOffsets = false, anchor = 'start') {
    if (!Number.isFinite(time) || time < 0) throw new Error('invalidTimeNode');
    const resolve = typeof anchor === 'function' ? anchor : targetAnchors[anchor];
    if (!resolve) throw new Error('invalidTargetAnchor');
    const offsets = targets.map(target => resolve(target));
    if (offsets.some(offset => !Number.isFinite(offset) || offset < 0)) throw new Error('invalidTargetAnchor');
    const anchored = targets.map((target, index) => target.properties.positionSeconds + offsets[index]);
    // A group keeps its layout and is placed by its own edge: earliest start, or latest end.
    const groupAnchor = anchor === 'end' ? Math.max(...anchored) : Math.min(...anchored);
    if (!targets.length) return [];
    return targets.map((target, index) => {
      const expected = target.properties.positionSeconds;
      let position = keepOffsets ? expected + time - groupAnchor : time - offsets[index];
      if (!Number.isFinite(position)) throw new Error('invalidMovePosition');
      // Absorb rounding when an end lands exactly on the project start.
      if (position < 0 && position > -1e-9) position = 0;
      if (position < 0) throw new Error('moveBeforeProjectStart');
      return { target, expected, position };
    });
  }
  function planMoves(reference, frame, targets, keepOffsets = false, anchor = 'start') {
    return planAtTime(nodeTime(reference, frame), targets, keepOffsets, anchor);
  }
  class Controller {
    constructor(rpc, notify = () => {}, delay = pause, store = null) {
      this.rpc = rpc; this.notify = notify; this.delay = delay;
      // Host handles outlive the page. They are recorded in the store so that the next page
      // can release what a closed page left behind; a closed page cannot do it itself.
      this.store = store; this.owned = { jobs: [], leases: [] }; this.reclaimed = null;
      this.reference = null; this.generation = 0; this.busy = false;
      this.activeJob = null; this.lastReport = null; this.waveRequest = 0; this.wavePending = Promise.resolve();
      // Project time in seconds that belongs to the timeline, not to any Event.
      this.timeNode = null;
    }
    async request(capability, params) {
      const result = await this.rpc(capability, params, 15000);
      if (!result || result.success === false || result.error && !result.success) {
        const error = new Error(result && result.error || 'emptyResponse'); error.result = result; throw error;
      }
      return result;
    }
    assertCurrent(generation) { if (generation !== this.generation) throw interrupted(); }
    track(kind, value, held) {
      const list = this.owned[kind], key = JSON.stringify(value), at = list.findIndex(item => JSON.stringify(item) === key);
      if (held === (at >= 0)) return;
      if (held) list.push(value); else list.splice(at, 1);
      if (this.store) try { this.store.set(JSON.stringify(this.owned)); } catch (_) {}
    }
    reclaim() {
      if (!this.reclaimed) this.reclaimed = (async () => {
        if (this.store?.ready) await this.store.ready;
        let left = null;
        try { left = this.store && JSON.parse(this.store.get() || 'null'); } catch (_) {}
        if (!left) return;
        // A job and its input are separate handles; release each so one stale token cannot keep the other alive.
        for (const pair of Array.isArray(left.jobs) ? left.jobs : []) for (const token of [pair[1], pair[0]])
          if (typeof token === 'string') try { await this.compute({ action: 'release', job: token }); } catch (_) {}
        for (const lease of Array.isArray(left.leases) ? left.leases : [])
          if (typeof lease === 'string') try { await this.request('Audio Session', { action: 'close', lease }); } catch (_) {}
        try { this.store.set(JSON.stringify(this.owned)); } catch (_) {}
      })();
      return this.reclaimed;
    }
    async openJob(request) {
      const opened = await this.compute(request), handles = { input: opened.input, job: opened.job };
      this.track('jobs', [handles.input, handles.job], true);
      return handles;
    }
    async selection(query = {}) {
      const selected = await this.request('Audio Session', { action: 'selection', ...query });
      for (const record of selected.events) this.track('leases', record.lease, true);
      return selected.events;
    }
    async poll(ticket) {
      const end = Date.now() + 20000;
      for (;;) {
        const result = await this.request('Audio Compute', { action: 'poll', ticket });
        if (!result.pending) return result;
        if (Date.now() >= end) throw new Error('analysisBridgeTimeout');
        await this.delay(10);
      }
    }
    async compute(request) {
      let submission = await this.request('Audio Compute', request);
      try { return await this.poll(submission.ticket); }
      catch (error) {
        // Creating a compute-only task can be retried after the old connection is discarded.
        if (request.action !== 'open' || !['transportLost', 'transportTimeout', 'responseMismatch'].includes(error.message)) throw error;
        submission = await this.request('Audio Compute', request);
        return this.poll(submission.ticket);
      }
    }
    async releaseAnalysis(analysis) {
      if (!analysis) return;
      try { await this.compute({ action: 'release', ...analysis }); } catch (_) {}
      this.track('jobs', [analysis.input, analysis.job], false);
    }
    async closeRecord(record) {
      if (!record) return;
      await this.releaseAnalysis(record.analysis);
      try { await this.request('Audio Session', { action: 'close', lease: record.lease }); } catch (_) {}
      this.track('leases', record.lease, false);
    }
    async points(job, kind) {
      const points = [];
      for (;;) {
        const page = await this.compute({ action: kind, job, first: points.length, count: 4096 });
        points.push(...page.points);
        if (page.points.length < 4096) return points;
      }
    }
    async melSpectrogram(job, generation) {
      let hex = '', first = 0, meta;
      do {
        this.assertCurrent(generation);
        const tile = await this.compute({ action: 'melSpectrogram', job, first, count: 128 });
        tile.minHz ??= 0;
        if (!Number.isInteger(tile.columns) || tile.columns < 1 || tile.columns > 1024 || tile.rows !== 96 ||
            !(tile.minHz >= 0 && tile.maxHz > tile.minHz && tile.columnFrames > 0) || !Number.isFinite(tile.origin) ||
            typeof tile.hex !== 'string' || tile.hex.length !== Math.min(128, tile.columns - first) * tile.rows * 2 ||
            !/^[0-9a-f]+$/.test(tile.hex)) throw new Error('invalidSpectrogramTile');
        if (!meta) meta = { columns:tile.columns, rows:tile.rows, origin:tile.origin, columnFrames:tile.columnFrames, minHz:tile.minHz, maxHz:tile.maxHz };
        else if (Object.keys(meta).some(key => meta[key] !== tile[key])) throw new Error('invalidSpectrogramTile');
        hex += tile.hex;
        first += tile.hex.length / (tile.rows * 2);
      } while (first < meta.columns);
      return { ...meta, hex };
    }
    // The second job slot may be held by someone else. The display job is given up for the task;
    // the next waveform query finds it missing and rebuilds it.
    async withSpareJob(task) {
      try { return await task(); }
      catch (error) {
        if (error.message !== 'sessionJobLimit' || !this.reference || !this.reference.analysis) throw error;
        await this.releaseAnalysis(this.reference.analysis);
        return task();
      }
    }
    // kind: also return that candidate list from a job that is not kept for display.
    async analyze(record, generation, showResults, kind = null) {
      const fresh = await this.request('Audio Session', { action: 'reset', lease: record.lease });
      if (!fresh.input.frames) throw new Error('emptyAudioEvent');
      // For display, ask for the finest waveform base; the backend widens it to fit its memory budget.
      // Zooming is then served from this one job instead of rereading PCM for every view.
      const handles = await this.openJob(showResults ? { action: 'open', input: fresh.input, config: { binFrames: 1, spectrogram: true } } : { action: 'open', input: fresh.input });
      this.activeJob = handles;
      let keep = false;
      try {
        let next = 0;
        while (next < fresh.input.frames) {
          this.assertCurrent(generation);
          const block = await this.request('Audio Session', { action: 'read', lease: record.lease, job: handles.job });
          if (!block.readFrames || !block.ticket) throw new Error('unexpectedAudioEnd');
          await this.poll(block.ticket);
          next = block.next;
          if (!kind) this.notify({ phase: showResults ? 'reading' : 'checking', progress: next / fresh.input.frames });
        }
        this.assertCurrent(generation);
        await this.compute({ action: 'finish', job: handles.job });
        let status;
        const end = Date.now() + 30000;
        do {
          this.assertCurrent(generation);
          status = await this.compute({ action: 'status', job: handles.job });
          if (status.state === 3 || status.state === 4) throw new Error(status.error || 'analysisFailed');
          if (status.state !== 2) await this.delay(10);
          if (Date.now() >= end) throw new Error('analysisTimeout');
        } while (status.state !== 2);
        const digest = await this.compute({ action: 'fingerprint', job: handles.job });
        const checked = await this.request('Audio Session', { action: 'check', lease: record.lease });
        const result = { properties: checked.properties, input: fresh.input, sha256: digest.sha256, truncated: status.truncated };
        if (showResults) {
          const wave = await this.compute({ action: 'waveform', job: handles.job, first: 0, count: fresh.input.frames, bins: Math.min(1024, Math.floor(30000 / fresh.input.channels)) });
          // A one-frame query is never merged, so it reports the resolution the job actually stores.
          const finest = await this.compute({ action: 'waveform', job: handles.job, first: 0, count: 1, bins: 1 });
          const candidates = {};
          for (const each of ['peaks', 'onsets']) candidates[each] = await this.points(handles.job, each);
          const rms = await this.compute({ action: 'rms', job: handles.job, first: 0, count: fresh.input.frames, points: 2048 });
          const flux = await this.compute({ action: 'flux', job: handles.job, first: 0, count: fresh.input.frames, points: 2048 });
          result.spectrogram = null;
          try { result.spectrogram = await this.melSpectrogram(handles.job, generation); }
          catch (error) { if (error.cancelled) throw error; }
          // The whole stored resolution stays in the page, so a view change is drawn at once
          // instead of showing a coarse placeholder until a round trip returns.
          let fine = null, fineError = null;
          try { fine = await this.downloadWave(handles.job, fresh.input, finest.binFrames, generation); }
          catch (error) { if (error.cancelled) throw error; fineError = error.message; }
          Object.assign(result, { wave, fine, fineError, rms, flux, ...candidates, analysis: handles, baseBinFrames: finest.binFrames });
        } else if (kind) result[kind] = await this.points(handles.job, kind);
        this.assertCurrent(generation);
        keep = showResults;
        return result;
      } finally {
        this.activeJob = null;
        if (!keep) await this.releaseAnalysis(handles);
      }
    }
    // Every stored bin of a finished job, fetched in pages that are never merged.
    async downloadWave(job, input, binFrames, generation) {
      const page = Math.max(1, Math.min(4096, Math.floor(30000 / input.channels)));
      const tile = { origin: input.origin, binFrames, channels: input.channels, bins: [] };
      for (let first = 0; first < input.frames; first += page * binFrames) {
        this.assertCurrent(generation);
        const part = await this.compute({ action: 'waveform', job, first, count: Math.min(page * binFrames, input.frames - first), bins: page });
        if (part.binFrames !== binFrames || part.origin !== input.origin + first || part.channels !== input.channels) throw new Error('waveformPageMismatch');
        for (const bin of part.bins) tile.bins.push(bin);
      }
      return tile;
    }
    async rebuildAnalysis(reference, generation) {
      await this.releaseAnalysis(reference.analysis);
      const refreshed = await this.analyze(reference, generation, true);
      if (refreshed.sha256 !== reference.sha256) {
        await this.releaseAnalysis(refreshed.analysis); reference.node = null; throw new Error('referencePcmChanged');
      }
      Object.assign(reference, refreshed);
    }
    async waveform(firstFrame, endFrame, bins = 1024) {
      const reference = this.reference, generation = this.generation, ticket = ++this.waveRequest;
      const previous = this.wavePending;
      const task = async () => {
        await previous.catch(() => {});
        if (!reference || this.busy || this.reference !== reference || ticket !== this.waveRequest) return null;
        this.assertCurrent(generation);
        const input = reference.input;
        const first = Math.max(0, Math.floor(firstFrame - input.origin));
        const end = Math.min(input.frames, Math.ceil(endFrame - input.origin));
        const count = end - first;
        if (count <= 0) throw new Error('invalidWaveformRange');
        bins = Math.max(1, Math.min(4096, Math.floor(bins), Math.floor(30000 / input.channels)));
        let wave, detail = null, detailError = null;
        const stale = ['transportLost', 'transportTimeout', 'responseMismatch', 'staleInstance', 'unknownJob'];
        const fromAnalysis = async () => {
          const query = () => this.compute({ action: 'waveform', job: reference.analysis.job, first, count, bins });
          try { return await query(); }
          catch (error) {
            if (!stale.includes(error.message)) throw error;
            await this.rebuildAnalysis(reference, generation);
            return query();
          }
        };
        try {
          // The analysis job answers every view it can show at two pixels per bin or finer.
          // Only a deeper zoom rereads its small range of PCM for exact samples.
          if (!needsReread(reference.baseBinFrames, count, bins)) wave = await fromAnalysis();
          else try {
            const checked = await this.request('Audio Session', { action: 'check', lease: reference.lease });
            const part = { ...checked.input, origin: input.origin + first, frames: count,
              validBegin: Math.max(0, input.validBegin - first), validEnd: Math.min(count, input.validEnd - first) };
            detail = await this.openJob({ action: 'open', input: part, config: { binFrames: Math.max(1, Math.ceil(count / bins)) } });
            let offset = first;
            while (offset < end) {
              this.assertCurrent(generation);
              if (ticket !== this.waveRequest) return null;
              const block = await this.request('Audio Session', { action: 'readRange', lease: reference.lease, job: detail.job, offset, count: end - offset });
              if (!block.readFrames || !block.ticket) throw new Error('unexpectedAudioEnd');
              await this.poll(block.ticket); offset = block.next;
            }
            await this.compute({ action: 'finish', job: detail.job });
            const deadline = Date.now() + 10000;
            for (;;) {
              this.assertCurrent(generation);
              const state = await this.compute({ action: 'status', job: detail.job });
              if (state.state === 2) break;
              if (state.state >= 3 || Date.now() >= deadline) throw new Error(state.error || 'analysisTimeout');
              await this.delay(10);
            }
            wave = await this.compute({ action: 'waveform', job: detail.job, first: 0, count, bins });
          } catch (error) {
            // Exact samples are an improvement, not a requirement: fall back to what the analysis job holds.
            if (error.cancelled) throw error;
            detailError = error.message; wave = await fromAnalysis();
          }
          const queryCurves = async () => {
            const curves = {};
            for (const action of ['rms', 'flux']) curves[action] = await this.compute({ action, job: reference.analysis.job, first, count, points: Math.max(2, bins) });
            return curves;
          };
          let curves;
          try { curves = await queryCurves(); }
          catch (error) {
            if (!stale.includes(error.message)) throw error;
            await this.rebuildAnalysis(reference, generation);
            curves = await queryCurves();
          }
          this.assertCurrent(generation);
          if (this.reference !== reference || ticket !== this.waveRequest) return null;
          return { ...wave, ...curves, detailError };
        } finally { await this.releaseAnalysis(detail); }
      };
      this.wavePending = task();
      return this.wavePending;
    }
    async remember() {
      if (this.busy) throw new Error('toolBusy');
      this.busy = true; const generation = ++this.generation; let candidate = null;
      try {
        await this.wavePending.catch(() => {});
        await this.reclaim();
        const selected = await this.selection();
        if (selected.length !== 1) {
          for (const record of selected) await this.closeRecord(record);
          throw new Error('selectOneReferenceEvent');
        }
        candidate = selected[0];
        // Keep only one reference job while building the next one.
        await this.closeRecord(this.reference); this.reference = null;
        const result = await this.analyze(candidate, generation, true);
        this.reference = { ...candidate, ...result, node: null };
        candidate = null; this.notify({ phase: 'ready', reference: this.reference });
        return this.reference;
      } finally { if (candidate) await this.closeRecord(candidate); this.busy = false; }
    }
    select(frame) {
      if (!this.reference || this.busy) throw new Error('referenceNotReady');
      const p = this.reference.properties;
      const minimum = Math.ceil(p.sourceStartFrame), maximum = Math.ceil(p.sourceEndFrame) - 1;
      if (maximum < minimum) throw new Error('noSelectableFrame');
      const selected = Math.max(minimum, Math.min(maximum, Math.round(frame)));
      anchorTime(p, selected); this.reference.node = selected;
      this.notify({ phase: 'selected', frame: selected }); return selected;
    }
    selectEdge(edge) {
      if (!this.reference || this.busy) throw new Error('referenceNotReady');
      if (edge !== 'start' && edge !== 'end') throw new Error('invalidEdge');
      const p = this.reference.properties;
      // Exact, possibly fractional, bounds: clicking the waveform can only reach whole frames.
      this.reference.node = edge === 'start' ? p.sourceStartFrame : p.sourceEndFrame;
      this.notify({ phase: 'selected', frame: this.reference.node }); return this.reference.node;
    }
    setTimeNode(seconds) {
      if (this.busy) throw new Error('toolBusy');
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) throw new Error('invalidTimeNode');
      this.timeNode = seconds; this.notify({ phase: 'timeNode', seconds }); return seconds;
    }
    clearTimeNode() { this.timeNode = null; this.notify({ phase: 'timeNode', seconds: null }); }
    async captureCursor() {
      if (this.busy) throw new Error('toolBusy');
      this.busy = true; let position;
      try {
        const play = await this.request('Get Play State', {});
        if (typeof play.position !== 'number' || !Number.isFinite(play.position)) throw new Error('cursorUnavailable');
        position = play.position;
      } finally { this.busy = false; }
      return this.setTimeNode(position);
    }
    nearest(frame, kind, radius) {
      if (!this.reference) throw new Error('referenceNotReady');
      if (kind === 'manual') return this.select(frame);
      const points = this.reference[kind] || [];
      let best = null, distance = Infinity;
      for (const point of points) if (Math.abs(point[0] - frame) < distance) { best = point; distance = Math.abs(point[0] - frame); }
      if (!best || distance > radius) return this.select(frame);
      return this.select(best[0]);
    }
    selectCandidate(kind) {
      if (!this.reference || this.busy) throw new Error('referenceNotReady');
      if (!['peaks', 'onsets'].includes(kind)) throw new Error('invalidCandidateKind');
      const best = strongest(this.reference[kind], this.reference.properties);
      if (best) return this.select(best[0]);
      this.reference.node = null; this.notify({ phase: 'selected', frame: null }); return null;
    }
    // Accepts the former boolean (keepOffsets) or { keepOffsets, anchor, destination }.
    async align(options = false) {
      const { keepOffsets = false, anchor = 'start', destination = 'reference' } =
        options && typeof options === 'object' ? options : { keepOffsets: !!options };
      if (this.busy) throw new Error('toolBusy');
      const detected = detectedAnchors.includes(anchor);
      if (!targetAnchors[anchor] && !detected) throw new Error('invalidTargetAnchor');
      if (destination !== 'reference' && destination !== 'timeline') throw new Error('invalidDestination');
      // The timeline node needs no reference Event, so nothing is read from or checked against one.
      const reference = destination === 'timeline' ? null : this.reference;
      if (destination === 'timeline') { if (this.timeNode === null) throw new Error('setTimeNode'); }
      else if (!reference || reference.node === null) throw new Error('chooseReferencePoint');
      this.busy = true; const generation = ++this.generation;
      let targets = [];
      const report = { moved: [], skipped: [], failed: null, remaining: 0, unknown: false, anchor, destination, time: null };
      try {
        await this.wavePending.catch(() => {});
        await this.reclaim();
        targets = await this.selection(reference ? { excludeClip: reference.properties.clipPtr } : {});
        if (!targets.length) throw new Error('selectTargetEvents');
        let time = this.timeNode;
        if (reference) {
          let verified;
          try { verified = await this.analyze(reference, generation, false); }
          catch (error) {
            // The check needs a second job. If that slot is taken, give up the display job for it;
            // the next waveform query finds it missing and rebuilds it.
            if (error.message !== 'sessionJobLimit') throw error;
            await this.releaseAnalysis(reference.analysis);
            verified = await this.analyze(reference, generation, false);
          }
          if (verified.sha256 !== reference.sha256) { reference.node = null; throw new Error('referencePcmChanged'); }
          reference.properties = verified.properties;
          time = nodeTime(reference.properties, reference.node);
        }
        let movable = targets, resolve = anchor;
        if (detected) {
          // Each target is placed by its own strongest transient or peak. Nothing is moved until every
          // target has been analysed; a target without one stays where it is and is reported.
          movable = [];
          for (let i = 0; i < targets.length; ++i) {
            this.assertCurrent(generation);
            const target = targets[i];
            this.notify({ phase: 'detecting', index: i + 1, count: targets.length, name: target.name });
            let found;
            try { found = await this.withSpareJob(() => this.analyze(target, generation, false, anchor)); }
            catch (error) {
              if (error.message !== 'emptyAudioEvent') throw error;
              report.skipped.push({ name: target.name, reason: error.message }); continue;
            }
            const best = strongest(found[anchor], found.properties);
            if (!best) { report.skipped.push({ name: target.name, reason: 'noCandidate' }); continue; }
            target.properties = found.properties;
            target.anchorSeconds = (best[0] - found.properties.sourceStartFrame) / found.properties.sampleRate;
            movable.push(target);
          }
          resolve = target => target.anchorSeconds;
        }
        const plan = planAtTime(time, movable, keepOffsets, resolve);
        report.time = time;
        this.lastReport = report;
        for (let i = 0; i < plan.length; ++i) {
          if (generation !== this.generation) { report.cancelled = true; report.remaining = plan.length - i; break; }
          const item = plan[i]; this.notify({ phase: 'moving', index: i + 1, count: plan.length, name: item.target.name });
          try {
            const move = { action: 'move', lease: item.target.lease, expectedPosition: item.expected, position: item.position };
            if (reference) Object.assign(move, { reference: reference.lease, referencePosition: reference.properties.positionSeconds });
            const result = await this.request('Audio Session', move);
            report.moved.push({ name: item.target.name, original: item.expected, actual: result.position });
          } catch (error) {
            if (error.result && error.result.positionVerified)
              report.moved.push({ name: item.target.name, original: item.expected, actual: error.result.position });
            report.failed = { name: item.target.name, error: error.message, result: error.result || null };
            report.remaining = plan.length - i - 1;
            report.unknown = error.result?.outcome === 'unknown' || ['ipc_timeout', 'emptyResponse', 'projectChangedDuringMove'].includes(error.message);
            break;
          }
        }
        this.lastReport = report; this.notify({ phase: 'complete', report }); return report;
      } finally {
        for (const target of targets) await this.closeRecord(target);
        this.busy = false;
      }
    }
    cancel() { ++this.generation; this.notify({ phase: 'cancelling' }); }
    async dispose() { this.cancel(); if (!this.busy) { await this.closeRecord(this.reference); this.reference = null; } }
  }
  return { Controller, anchorTime, nodeTime, edgeOf, planAtTime, planMoves, needsReread };
});
