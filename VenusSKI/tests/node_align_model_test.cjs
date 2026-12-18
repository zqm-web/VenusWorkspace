'use strict';
const assert = require('node:assert/strict');
const { Controller, anchorTime, nodeTime, edgeOf, planAtTime } = require('../Source/panel/tools/node-align-model.js');
const clone = value => JSON.parse(JSON.stringify(value));
function fakeHost() {
  const events = new Map();
  for (const [id, position] of [[1, 2], [2, 8], [3, 12], [4, 15]]) events.set(id, {
    id, name: 'event-' + id, alive: true, source: 'pcm-a', properties: {
      clipPtr: '0x' + id, positionSeconds: position, lengthSeconds: 1,
      sourceStartFrame: 100.25, sourceEndFrame: 48100.25, sampleRate: 48000,
      channels: 2, bitsPerSample: 24, byteOrder: 0, sampleFormat: 1, eventStartSample: 100, eventEndSample: 48101
    }
  });
  const state = { events, selected: [1], leases: new Map(), jobs: new Map(), tickets: new Map(), serial: 0, generation: 1, moves: [], failMove: 0, lostOpen: false, loseAfterMove: false, cursor: 5, cursorReads: 0, jobLimit: 2, actions: [], pages: [], failPages: false };
  const get = lease => {
    const row = state.leases.get(lease); if (!row || row.generation !== state.generation) throw new Error('eventLeaseExpired');
    const event = events.get(row.id); if (!event.alive) throw new Error('eventUnavailable');
    if (event.properties.sourceStartFrame !== row.sourceStartFrame) throw new Error('referenceSourceChanged');
    return event;
  };
  const input = event => ({ rate: 48000, channels: 2, bits: 24, encoding: 1, bigEndian: false,
    origin: event.properties.eventStartSample, frames: event.properties.eventEndSample - event.properties.eventStartSample,
    validBegin: .25, validEnd: 48000.25 });
  function compute(q) {
    if (q.action === 'open') {
      if (state.lostOpen) { state.lostOpen = false; throw new Error('transportLost'); }
      // Same limits as the backend: two jobs per connection, at most 32768 stored bins per channel.
      if (state.jobs.size >= state.jobLimit) throw new Error('sessionJobLimit');
      const id = 'j' + (++state.serial);
      state.jobs.set(id, { frames: 0, total: q.input.frames, origin: q.input.origin, source: null,
        binFrames: Math.max(q.config?.binFrames || 256, Math.ceil(q.input.frames / 32768)) });
      return { job: id, input: 'i' + id };
    }
    if (q.action === 'release' && !state.jobs.has(q.job)) throw new Error('unknownHandle');
    const job = state.jobs.get(q.job); if (!job) throw new Error('unknownJob');
    if (q.action === 'release') { state.jobs.delete(q.job); return {}; }
    if (q.action === 'finish') { assert.equal(job.frames, job.total); return {}; }
    if (q.action === 'status') return { state: 2, processed: job.frames, submitted: job.frames, truncated: false };
    if (q.action === 'fingerprint') return { sha256: job.source };
    if (q.action === 'melSpectrogram') {
      const columns = 160, rows = 96, count = Math.min(q.count, columns - q.first);
      const pixels = Buffer.alloc(count * rows);
      for (let col = 0; col < count; ++col) pixels[col * rows + (col + q.first < 80 ? 15 : 45)] = 240;
      return { columns, rows, columnFrames: 301, minHz: 20, maxHz: 20000, origin: job.origin, hex: pixels.toString('hex') };
    }
    if (q.action === 'waveform') {
      // Stored bins are merged by a whole factor until the tile fits the requested bin count.
      const begin = Math.floor(q.first / job.binFrames), cells = Math.ceil(Math.min(q.first + q.count, job.frames) / job.binFrames) - begin;
      const factor = Math.max(1, Math.ceil(cells / q.bins));
      // Full-width pages are the whole-waveform download; the overview and views ask for fewer bins.
      if (q.bins === 4096) { if (state.failPages) throw new Error('resultPageTooLarge'); state.pages.push({ first: q.first, count: q.count }); }
      return { origin: job.origin + begin * job.binFrames, binFrames: job.binFrames * factor, channels: 2, processed: job.frames, bins: [[-.5,.8,100,101,200],[-.8,.5,100,200,101]] };
    }
    if (q.action === 'peaks' || q.action === 'onsets') return { points: q.first ? [] : job.event && job.event[q.action] || state[q.action] || [[24100, .8]] };
    if (q.action === 'rms' || q.action === 'flux') return { hopFrames: 120, windowFrames: q.action === 'flux' ? 1024 : 1920,
      points: Array.from({ length: 401 }, (_, i) => [100 + i * 120, .4 * Math.exp(-Math.abs(100 + i * 120 - 24100) / 5000)]) };
    throw new Error('unexpectedCompute');
  }
  const enqueue = result => { const ticket = String(++state.serial); state.tickets.set(ticket, result); return { success: true, ticket }; };
  state.rpc = async (cap, q) => {
    try {
      state.actions.push(q.action || cap);
      if (cap === 'Audio Compute') {
        if (q.action === 'poll') { const result = state.tickets.get(q.ticket); assert.ok(result); state.tickets.delete(q.ticket); return result; }
        let result; try { result = { success: true, ...compute(q) }; } catch (error) { result = { success: false, error: error.message }; }
        return enqueue(result);
      }
      if (cap === 'Get Play State') {
        ++state.cursorReads;
        return state.cursor === null ? { success: false, error: 'No ITransportDevice' } : { success: true, isPlaying: false, isRecording: false, position: state.cursor };
      }
      assert.equal(cap, 'Audio Session');
      if (q.action === 'selection') {
        const selected = [];
        for (const id of state.selected) {
          const event = events.get(id); if (event.properties.clipPtr === q.excludeClip) continue;
          const lease = 'l' + (++state.serial);
          state.leases.set(lease, { id, generation: state.generation, sourceStartFrame: event.properties.sourceStartFrame });
          selected.push({ lease, name: event.name, properties: clone(event.properties), input: input(event) });
        }
        return { success: true, events: selected };
      }
      if (q.action === 'close') { state.leases.delete(q.lease); return { success: true }; }
      const event = get(q.lease);
      if (q.action === 'reset' || q.action === 'check') return { success: true, properties: clone(event.properties), input: input(event) };
      if (q.action === 'read' || q.action === 'readRange') {
        const job = state.jobs.get(q.job); const read = Math.min(20000, job.total - job.frames);
        job.frames += read; job.source = event.source; job.event = event;
        return { ...enqueue({ success: true }), readFrames: read, next: q.action === 'readRange' ? q.offset + read : job.frames, eof: job.frames === job.total };
      }
      if (q.action === 'move') {
        if (state.failMove === event.id) throw new Error('moveCommandFailed');
        // Like the native adapter, the reference check only applies when a reference is sent.
        if ('reference' in q) {
          const ref = get(q.reference);
          if (ref.properties.positionSeconds !== q.referencePosition) throw new Error('referenceMovedSincePlan');
        } else assert.ok(!('referencePosition' in q));
        if (event.properties.positionSeconds !== q.expectedPosition) throw new Error('targetMovedSincePlan');
        state.moves.push({ id: event.id, position: q.position, referenced: 'reference' in q }); event.properties.positionSeconds = q.position;
        if (state.unknownAfterMove) return { success: false, error: 'eventLeaseExpired', outcome: 'unknown', commandAttempted: true };
        if (state.loseAfterMove) throw new Error('ipc_timeout');
        return { success: true, position: q.position, positionVerified: true };
      }
      throw new Error('unexpectedHostAction');
    } catch (error) { return { success: false, error: error.message }; }
  };
  return state;
}
module.exports = { fakeHost };
if (require.main === module) (async function () {
  let passed = 0;
  async function test(name, fn) { await fn(); ++passed; console.log('PASS ' + name); }
  const setup = async notify => { const host = fakeHost(); const controller = new Controller(host.rpc, notify, async () => {}); await controller.remember(); controller.select(24100); host.selected = [2,3]; return { host, controller }; };
  await test('fractional source frames map to timeline without source length confusion', async () => {
    assert.equal(anchorTime({ positionSeconds: 8, sourceStartFrame: 100.25, sourceEndFrame: 48100.25, sampleRate: 48000 }, 24100.25), 8.5);
    assert.throws(() => anchorTime({ sourceStartFrame: 10, sourceEndFrame: 20 }, 20));
  });
  await test('record, manual pick, target selection and separate start alignment', async () => {
    const { host, controller } = await setup(); const report = await controller.align();
    assert.equal(report.moved.length, 2); assert.equal(host.moves[0].position, host.moves[1].position);
    assert.equal(host.events.get(1).properties.positionSeconds, 2); assert.equal(host.leases.size, 1); assert.equal(host.jobs.size, 1);
  });
  await test('zoom rereads bounded view, yields sample detail and releases temporary job', async () => {
    const { host, controller } = await setup();
    const wave = await controller.waveform(24100, 24132, 512);
    assert.equal(wave.binFrames, 1); assert.equal(wave.origin, 24100);
    assert.equal(host.jobs.size, 1); assert.equal(host.moves.length, 0);
    await controller.align(); assert.equal(host.moves.length, 2);
  });
  await test('wide waveform reconnect rebuilds stale analysis and preserves node', async () => {
    const host = fakeHost(); host.events.get(1).properties.eventEndSample = 200100;
    host.events.get(1).properties.sourceEndFrame = 200100;
    const controller = new Controller(host.rpc, () => {}, async () => {});
    await controller.remember(); controller.select(24100); host.jobs.clear();
    const wave = await controller.waveform(100, 200100, 512);
    assert.ok(wave.bins.length); assert.equal(controller.reference.node, 24100); assert.equal(host.jobs.size, 1);
  });
  await test('group mode preserves target offsets', async () => {
    const { host, controller } = await setup(); await controller.align(true);
    assert.equal(host.moves[1].position - host.moves[0].position, 4);
  });
  await test('reference move follows node and renaming does not change identity', async () => {
    const { host, controller } = await setup(); host.events.get(1).name = 'renamed'; host.events.get(1).properties.positionSeconds = 6;
    await controller.align(); assert.ok(Math.abs(host.moves[0].position - (6 + 23999.75 / 48000)) < 1e-12);
  });
  await test('same-length PCM change blocks all moves and clears stale node', async () => {
    const { host, controller } = await setup(); host.events.get(1).source = 'pcm-b';
    await assert.rejects(controller.align(), /referencePcmChanged/); assert.equal(host.moves.length, 0); assert.equal(controller.reference.node, null);
  });
  await test('project switch, deletion and crop invalidate reference', async () => {
    for (const change of [h => ++h.generation, h => { h.events.get(1).alive = false; }, h => { h.events.get(1).properties.sourceStartFrame = 500; }]) {
      const { host, controller } = await setup(); change(host); await assert.rejects(controller.align()); assert.equal(host.moves.length, 0);
    }
  });
  await test('failed item reports partial completion and stops subsequent edits', async () => {
    const { host, controller } = await setup(); host.selected = [2,3,4]; host.failMove = 3;
    const report = await controller.align(); assert.equal(report.moved.length, 1); assert.equal(report.remaining, 1); assert.equal(report.failed.name, 'event-3'); assert.equal(host.moves.length, 1);
  });
  await test('lost edit response is unknown and is never blindly retried', async () => {
    const { host, controller } = await setup(); host.loseAfterMove = true;
    const report = await controller.align(); assert.equal(report.unknown, true); assert.equal(host.moves.length, 1);
  });
  await test('post-command host invalidation reports unknown and does not retry', async () => {
    const { host, controller } = await setup(); host.unknownAfterMove = true;
    const report = await controller.align(); assert.equal(report.unknown, true); assert.equal(host.moves.length, 1);
    assert.equal(report.remaining, 1);
  });
  await test('backend reconnect preserves chosen reference point', async () => {
    const { host, controller } = await setup(); const before = controller.reference.node; host.lostOpen = true;
    await controller.align(); assert.equal(controller.reference.node, before); assert.equal(host.moves.length, 2);
  });
  await test('peak and transient snap is local and manual point is frame-accurate', async () => {
    const { controller } = await setup(); assert.equal(controller.nearest(24105, 'onsets', 16), 24100);
    assert.equal(controller.nearest(40100, 'peaks', 16), 40100);
    assert.equal(controller.nearest(24105, 'manual', 16), 24105);
    controller.reference.onsets = [];
    assert.equal(controller.nearest(32100, 'onsets', 16), 32100);
    assert.equal(controller.select(100.25), 101);
  });
  await test('automatic selection uses strongest valid candidate and clears missing candidates', async () => {
    const { controller } = await setup();
    controller.reference.peaks = [[99, 10], [24100, .8], [12100, .9], [36100, .9]];
    assert.equal(controller.selectCandidate('peaks'), 12100);
    assert.equal(controller.selectCandidate('onsets'), 24100);
    controller.reference.onsets = [];
    assert.equal(controller.selectCandidate('onsets'), null);
    assert.equal(controller.reference.node, null);
    await assert.rejects(controller.align(), /chooseReferencePoint/);
  });
  await test('new reference candidates replace the prior automatic point', async () => {
    const { host, controller } = await setup();
    controller.selectCandidate('onsets'); host.onsets = [[12100, .7]]; host.selected = [1];
    await controller.remember(); assert.equal(controller.reference.node, null);
    assert.equal(controller.selectCandidate('onsets'), 12100);
    assert.ok(controller.reference.rms.points.length);
  });
  await test('zoom RMS uses full reference curve and rebuilds stale jobs without changing chosen point', async () => {
    const { host, controller } = await setup(); const rms = controller.reference.rms;
    const wave = await controller.waveform(24100, 24132, 512);
    assert.deepEqual(wave.rms, rms);
    assert.deepEqual(wave.flux, controller.reference.flux);
    host.jobs.clear();
    const recovered = await controller.waveform(24100, 24132, 512);
    assert.deepEqual(recovered.rms, rms); assert.equal(controller.reference.node, 24100);
    assert.equal(host.jobs.size, 1); assert.equal(host.moves.length, 0);
  });
  await test('cancelled acquisition discards late results and frees resources', async () => {
    const host = fakeHost(); let controller;
    controller = new Controller(host.rpc, event => { if (event.phase === 'reading') controller.cancel(); }, async () => {});
    await assert.rejects(controller.remember(), /cancelled/); assert.equal(controller.reference, null); assert.equal(host.jobs.size, 0); assert.equal(host.leases.size, 0);
  });
  await test('ambiguous reference selection and selecting only reference do not move', async () => {
    const host = fakeHost(); host.selected = [1,2]; const controller = new Controller(host.rpc, () => {}, async () => {});
    await assert.rejects(controller.remember(), /selectOneReferenceEvent/); assert.equal(host.leases.size, 0);
    host.selected = [1]; await controller.remember(); controller.select(24100);
    await assert.rejects(controller.align(), /selectTargetEvents/); assert.equal(host.moves.length, 0);
  });
  const longEvent = host => Object.assign(host.events.get(1).properties, { eventEndSample: 178748, sourceEndFrame: 178748.25, lengthSeconds: 178648 / 48000 });
  const memoryStore = () => { let value = null; return { get: () => value, set: next => { value = next; }, read: () => JSON.parse(value) }; };
  await test('zoom is served from the fine analysis job without rereading PCM', async () => {
    const host = fakeHost(); longEvent(host);
    const controller = new Controller(host.rpc, () => {}, async () => {}); await controller.remember();
    assert.equal(controller.reference.baseBinFrames, 6);
    // The stored resolution is fetched whole at record time, in unmerged pages that line up.
    const fine = controller.reference.fine;
    assert.equal(fine.binFrames, 6); assert.equal(fine.origin, 100); assert.equal(fine.channels, 2);
    assert.equal(host.pages.length, Math.ceil(178648 / (4096 * 6)));
    assert.deepEqual(host.pages.map(page => page.first), host.pages.map((_, index) => index * 4096 * 6));
    assert.equal(host.pages.reduce((sum, page) => sum + page.count, 0), 178648);
    host.actions.length = 0;
    const wave = await controller.waveform(6148, 20020, 990);
    assert.equal(wave.binFrames, 18); assert.equal(wave.detailError, null);
    assert.ok(!host.actions.includes('readRange') && !host.actions.includes('open')); assert.equal(host.jobs.size, 1);
    // Bins would be wider than two pixels here, so exact samples are reread for this small range only.
    const deep = await controller.waveform(24100, 24600, 990);
    assert.equal(deep.binFrames, 1); assert.ok(host.actions.includes('readRange')); assert.equal(host.jobs.size, 1);
  });
  await test('a waveform that cannot be fetched whole still records the reference', async () => {
    const host = fakeHost(); longEvent(host); host.failPages = true;
    const controller = new Controller(host.rpc, () => {}, async () => {}); await controller.remember();
    assert.equal(controller.reference.fine, null); assert.equal(controller.reference.fineError, 'resultPageTooLarge');
    assert.ok(controller.reference.wave.bins.length);
    const wave = await controller.waveform(6148, 20020, 990); assert.equal(wave.binFrames, 18);
  });
  await test('a job slot held by someone else degrades deep zoom instead of failing it', async () => {
    const host = fakeHost(); longEvent(host); host.jobs.set('orphan', { frames: 0, total: 1, origin: 0, binFrames: 256, source: null });
    const controller = new Controller(host.rpc, () => {}, async () => {}); await controller.remember(); controller.select(24100);
    const wave = await controller.waveform(24100, 24600, 990);
    assert.equal(wave.detailError, 'sessionJobLimit'); assert.equal(wave.binFrames, 6);
    assert.ok(wave.rms.points.length); assert.equal(controller.reference.node, 24100); assert.equal(host.jobs.size, 2);
  });
  await test('with one foreign job the reference check still runs and the display job is rebuilt afterwards', async () => {
    const host = fakeHost(); host.jobs.set('orphan', { frames: 0, total: 1, origin: 0, binFrames: 256, source: null });
    const controller = new Controller(host.rpc, () => {}, async () => {}); await controller.remember(); controller.select(24100);
    host.selected = [2, 3];
    const report = await controller.align(); assert.equal(report.moved.length, 2); assert.equal(host.jobs.size, 1);
    const wave = await controller.waveform(100, 48100, 512);
    assert.ok(wave.bins.length); assert.equal(controller.reference.node, 24100); assert.equal(host.jobs.size, 2);
    host.events.get(1).source = 'pcm-b';
    await assert.rejects(controller.align(), /referencePcmChanged/); assert.equal(host.moves.length, 2);
  });
  await test('handles are recorded while held and the next page releases what a closed page left', async () => {
    const host = fakeHost(), store = memoryStore();
    const closed = new Controller(host.rpc, () => {}, async () => {}, store); await closed.remember();
    assert.equal(store.read().jobs.length, 1); assert.equal(store.read().leases.length, 1);
    assert.equal(host.jobs.size, 1); assert.equal(host.leases.size, 1);
    // The first page is gone without releasing anything. A second page with the same store starts.
    const next = new Controller(host.rpc, () => {}, async () => {}, store); await next.remember(); next.select(24100);
    assert.equal(host.jobs.size, 1); assert.equal(host.leases.size, 1);
    assert.equal(store.read().jobs.length, 1); assert.notDeepEqual(store.read().jobs[0], closed.owned.jobs[0]);
    const deep = await next.waveform(24100, 24132, 512); assert.equal(deep.detailError, null); assert.equal(deep.binFrames, 1);
    host.selected = [2, 3]; await next.align(); assert.equal(host.moves.length, 2);
    assert.equal(store.read().jobs.length, 1); assert.equal(store.read().leases.length, 1);
    await next.dispose(); assert.deepEqual(store.read(), { jobs: [], leases: [] }); assert.equal(host.jobs.size, 0); assert.equal(host.leases.size, 0);
  });
  await test('reclaim tolerates stale tokens, a broken store and no store', async () => {
    const host = fakeHost(), store = memoryStore(); store.set(JSON.stringify({ jobs: [['igone', 'gone'], [7, null]], leases: ['expired', 3] }));
    const controller = new Controller(host.rpc, () => {}, async () => {}, store); await controller.remember();
    assert.equal(store.read().jobs.length, 1); assert.equal(host.jobs.size, 1);
    const broken = new Controller(host.rpc, () => {}, async () => {}, { get() { throw new Error('denied'); }, set() { throw new Error('denied'); } });
    host.selected = [2]; await broken.remember(); await broken.dispose();
    await new Controller(host.rpc, () => {}, async () => {}).reclaim();
  });
  await test('timeline node comes from the cursor and aligns without any reference Event', async () => {
    const host = fakeHost(); host.selected = [2, 3, 4]; host.cursor = 20.125;
    const controller = new Controller(host.rpc, () => {}, async () => {});
    await assert.rejects(controller.align({ destination: 'timeline' }), /setTimeNode/);
    assert.equal(await controller.captureCursor(), 20.125); assert.equal(host.cursorReads, 1);
    host.cursor = 99;
    const report = await controller.align({ destination: 'timeline' });
    assert.equal(report.moved.length, 3); assert.equal(report.time, 20.125); assert.equal(host.cursorReads, 1);
    assert.deepEqual(host.moves, [2, 3, 4].map(id => ({ id, position: 20.125, referenced: false })));
    assert.equal(host.jobs.size, 0); assert.equal(host.leases.size, 0); assert.equal(controller.reference, null);
  });
  await test('timeline node stays fixed when Events move and does not exclude a remembered reference', async () => {
    const { host, controller } = await setup(); controller.setTimeNode(30);
    host.events.get(1).properties.positionSeconds = 6; host.selected = [1, 2];
    const report = await controller.align({ destination: 'timeline' });
    assert.deepEqual(host.moves.map(move => [move.id, move.position]), [[1, 30], [2, 30]]);
    assert.equal(report.time, 30); assert.equal(controller.timeNode, 30); assert.equal(controller.reference.node, 24100);
    assert.equal(host.leases.size, 1); assert.equal(host.jobs.size, 1);
  });
  await test('timeline node rejects invalid times and unreadable cursor without changing the node', async () => {
    const host = fakeHost(); const controller = new Controller(host.rpc, () => {}, async () => {});
    controller.setTimeNode(4);
    for (const value of [-1, NaN, Infinity, '3']) assert.throws(() => controller.setTimeNode(value), /invalidTimeNode/);
    host.cursor = null; await assert.rejects(controller.captureCursor(), /No ITransportDevice/);
    host.cursor = -2; await assert.rejects(controller.captureCursor(), /invalidTimeNode/);
    assert.equal(controller.timeNode, 4); assert.equal(controller.busy, false);
    controller.clearTimeNode(); assert.equal(controller.timeNode, null);
  });
  await test('end anchor puts each target end on the node', async () => {
    const host = fakeHost(); host.events.get(3).properties.lengthSeconds = 2.5; host.selected = [2, 3];
    const controller = new Controller(host.rpc, () => {}, async () => {}); controller.setTimeNode(20);
    const report = await controller.align({ destination: 'timeline', anchor: 'end' });
    assert.equal(report.anchor, 'end');
    assert.deepEqual(host.moves.map(move => [move.id, move.position]), [[2, 19], [3, 17.5]]);
  });
  await test('group layout is placed by earliest start or by latest end', async () => {
    const targets = [{ properties: { positionSeconds: 8, lengthSeconds: 1 } }, { properties: { positionSeconds: 12, lengthSeconds: 4 } },
      { properties: { positionSeconds: 9, lengthSeconds: 10 } }];
    assert.deepEqual(planAtTime(20, targets, true, 'start').map(item => item.position), [20, 24, 21]);
    // The latest end is 19 (third target), so the whole group shifts by one second.
    assert.deepEqual(planAtTime(20, targets, true, 'end').map(item => item.position), [9, 13, 10]);
    assert.deepEqual(planAtTime(20, targets, false, 'end').map(item => item.position), [19, 16, 10]);
    assert.throws(() => planAtTime(20, targets, false, 'middle'), /invalidTargetAnchor/);
  });
  await test('moves before the project start are refused before any edit', async () => {
    const host = fakeHost(); host.selected = [2, 3];
    const controller = new Controller(host.rpc, () => {}, async () => {}); controller.setTimeNode(.5);
    await assert.rejects(controller.align({ destination: 'timeline', anchor: 'end' }), /moveBeforeProjectStart/);
    assert.equal(host.moves.length, 0); assert.equal(host.leases.size, 0);
    controller.setTimeNode(1);
    await controller.align({ destination: 'timeline', anchor: 'end' });
    assert.deepEqual(host.moves.map(move => move.position), [0, 0]);
  });
  await test('reference Event start and end are exact nodes', async () => {
    const { host, controller } = await setup(); const p = controller.reference.properties;
    assert.equal(controller.selectEdge('end'), 48100.25); assert.equal(edgeOf(p, controller.reference.node), 'end');
    assert.equal(nodeTime(p, controller.reference.node), 3); assert.throws(() => nodeTime(p, 48100.5), /anchorOutsideEvent/);
    await controller.align({ anchor: 'end' });
    assert.deepEqual(host.moves.map(move => [move.id, move.position, move.referenced]), [[2, 2, true], [3, 2, true]]);
    host.selected = [4];
    assert.equal(controller.selectEdge('start'), 100.25); assert.equal(edgeOf(p, controller.reference.node), 'start');
    await controller.align();
    assert.equal(host.moves[2].position, 2); assert.equal(edgeOf(p, 24100), null);
    assert.throws(() => controller.selectEdge('middle'), /invalidEdge/);
    assert.equal(controller.select(controller.reference.node + 1), 101);
  });
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' is not ' + expected);
  const detecting = () => {
    const host = fakeHost(); host.selected = [2, 3];
    // Event 2: strongest transient .75 s after its start; Event 3: .5 s after its start.
    host.events.get(2).onsets = [[12100.25, .5], [36100.25, .9]]; host.events.get(3).onsets = [[24100.25, .4]];
    host.events.get(2).peaks = [[100.25, 1]]; host.events.get(3).peaks = [[4900.25, .3], [9700.25, .3]];
    return host;
  };
  await test('each target is placed by its own strongest transient or peak', async () => {
    const host = detecting(), controller = new Controller(host.rpc, () => {}, async () => {}); controller.setTimeNode(10);
    const report = await controller.align({ destination: 'timeline', anchor: 'onsets' });
    assert.deepEqual(host.moves.map(move => move.id), [2, 3]); close(host.moves[0].position, 9.25); close(host.moves[1].position, 9.5);
    assert.deepEqual(report.skipped, []); assert.equal(report.anchor, 'onsets');
    assert.equal(host.jobs.size, 0); assert.equal(host.leases.size, 0);
    // Every target is analysed before the first edit.
    assert.ok(host.actions.lastIndexOf('fingerprint') < host.actions.indexOf('move'));
    // Peaks: the full-scale one at the very start, and the earlier of two equal ones.
    host.moves.length = 0; await controller.align({ destination: 'timeline', anchor: 'peaks' });
    close(host.moves[0].position, 10); close(host.moves[1].position, 9.9);
    await assert.rejects(controller.align({ destination: 'timeline', anchor: 'loudest' }), /invalidTargetAnchor/);
  });
  await test('a target without a usable transient stays in place and is reported', async () => {
    const host = detecting(); host.selected = [2, 3, 4];
    host.events.get(3).onsets = []; host.events.get(4).onsets = [[48200, .9], [50, .9], [NaN, 1]];
    const controller = new Controller(host.rpc, () => {}, async () => {}); controller.setTimeNode(10);
    const report = await controller.align({ destination: 'timeline', anchor: 'onsets' });
    assert.deepEqual(host.moves.map(move => move.id), [2]); assert.equal(report.moved.length, 1);
    assert.deepEqual(report.skipped, [{ name: 'event-3', reason: 'noCandidate' }, { name: 'event-4', reason: 'noCandidate' }]);
    assert.equal(host.events.get(3).properties.positionSeconds, 12); assert.equal(host.jobs.size, 0); assert.equal(host.leases.size, 0);
    host.selected = [3]; const none = await controller.align({ destination: 'timeline', anchor: 'onsets' });
    assert.equal(none.moved.length, 0); assert.equal(none.skipped.length, 1); assert.equal(host.moves.length, 1);
  });
  await test('group layout puts the earliest detected transient on the node', async () => {
    const host = detecting(), controller = new Controller(host.rpc, () => {}, async () => {}); controller.setTimeNode(10);
    await controller.align({ destination: 'timeline', anchor: 'onsets', keepOffsets: true });
    // Transients sit at 8.75 and 12.5; both Events shift by 1.25.
    close(host.moves[0].position, 9.25); close(host.moves[1].position, 13.25);
  });
  await test('cancelling during target detection moves nothing and frees every handle', async () => {
    const host = detecting(); let controller;
    controller = new Controller(host.rpc, event => { if (event.phase === 'detecting' && event.index === 2) controller.cancel(); }, async () => {});
    controller.setTimeNode(10);
    await assert.rejects(controller.align({ destination: 'timeline', anchor: 'onsets' }), /cancelled/);
    assert.equal(host.moves.length, 0); assert.equal(host.jobs.size, 0); assert.equal(host.leases.size, 0); assert.equal(controller.busy, false);
  });
  await test('detected target anchors follow a reference node and survive a job slot held elsewhere', async () => {
    const host = detecting(); host.selected = [1]; host.jobs.set('orphan', { frames: 0, total: 1, origin: 0, binFrames: 256, source: null });
    const phases = [], controller = new Controller(host.rpc, event => phases.push(event.phase), async () => {});
    await controller.remember(); const node = nodeTime(controller.reference.properties, controller.select(24100)); host.selected = [1, 2, 3];
    const report = await controller.align({ anchor: 'onsets' });
    // The reference itself is not a target.
    assert.deepEqual(host.moves.map(move => [move.id, move.referenced]), [[2, true], [3, true]]);
    close(host.moves[0].position, node - .75); close(host.moves[1].position, node - .5); close(report.time, node);
    assert.equal(host.jobs.size, 1); assert.equal(phases.filter(phase => phase === 'detecting').length, 2);
    const wave = await controller.waveform(100, 48100, 512); assert.ok(wave.bins.length); assert.equal(host.jobs.size, 2);
  });
  console.log(JSON.stringify({ passed, host: 'fake', editsToNuendo: false }));
})().catch(error => { console.error(error); process.exitCode = 1; });
