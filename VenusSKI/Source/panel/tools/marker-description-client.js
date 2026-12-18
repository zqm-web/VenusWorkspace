(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./marker-naming-model.js') : root.MarkerNaming);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MarkerDescriptions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M) {
  'use strict';
  const PROJECT = 'projects/active', TRACKS = PROJECT + '/tracks/marker-tracks';
  class Client {
    constructor(request, conditionalWrite) { this.request = request; this.conditionalWrite = conditionalWrite; }
    async call(path, body, etag) {
      const response = await (body === undefined ? this.request : this.conditionalWrite)({
        method: body === undefined ? 'GET' : 'PATCH', path,
        ...(body === undefined ? {} : { body, precondition: { etag } })
      });
      if (response?.status === 412) throw Error('markerPreconditionFailed');
      if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) throw Error('markerRequestFailed');
      const value = typeof response.body === 'string' ? response.body ? JSON.parse(response.body) : null : response.body;
      return { value, etag: response.etag };
    }
    async capture(targets) {
      const { value: revision } = await this.call(PROJECT + '/revision');
      const { value: project } = await this.call(PROJECT);
      const { value: tracks } = await this.call(TRACKS);
      if (!Array.isArray(tracks) || new Set(tracks.map(t => t.id)).size !== tracks.length ||
          tracks.some(t => !Number.isSafeInteger(t.id) || t.id < 0)) throw Error('invalidMarkerTracks');
      const wanted = targets ? new Set(targets.map(t => t.track)) : new Set(tracks.map(t => t.id));
      if ([...wanted].some(id => !tracks.some(t => t.id === id))) throw Error('markerMissing');
      const cycles = [];
      for (const track of tracks.filter(t => wanted.has(t.id))) {
        const { value } = await this.call(TRACKS + '/' + track.id + '/cycle-markers');
        if (!Array.isArray(value)) throw Error('invalidMarkers');
        cycles.push(...value.map(marker => ({ ...marker, track: track.id })));
      }
      const final = await this.call(PROJECT + '/revision');
      if (!M.equal(revision, final.value)) throw Error('projectChangedDuringRead');
      const context = { revision, project, tracks, cycles, etag: final.etag };
      M.identity(context); M.indexed(cycles);
      return context;
    }
    async observe(target, identity) {
      const read = await this.call(TRACKS + '/' + target.track + '/cycle-markers/' + target.id);
      this.checkProjectTag(read.etag, identity);
      if (!Array.isArray(read.value) || read.value.length !== 1) throw Error('markerMissing');
      const marker = { ...read.value[0], track: target.track };
      M.indexed([marker]);
      if (marker.id !== target.id) throw Error('markerMissing');
      return { marker, etag: read.etag };
    }
    checkProjectTag(etag, identity) {
      if (typeof etag !== 'string' || !/^"[^";]+;[0-9]+"$/.test(etag)) throw Error('hostPreconditionRequired');
      if (!etag.startsWith('"' + identity.project + ';')) throw Error('projectChanged');
    }
    async selection(context) {
      if (!context) return this.capture();
      const identity = M.identity(context), cycles = [];
      let etag;
      for (const track of context.tracks) {
        const read = await this.call(TRACKS + '/' + track.id + '/cycle-markers');
        this.checkProjectTag(read.etag, identity);
        if (etag && etag !== read.etag) throw Error('projectChangedDuringRead');
        if (!Array.isArray(read.value)) throw Error('invalidMarkers');
        etag = read.etag;
        cycles.push(...read.value.map(marker => ({ ...marker, track: track.id })));
      }
      M.indexed(cycles);
      return { ...context, cycles, etag };
    }
    async apply(before, changes, onResult) {
      const identity = M.identity(before), results = [];
      for (const target of changes) {
        let result;
        try {
          M.key(target);
          const fresh = await this.observe(target, identity);
          if (fresh.marker.description !== target.description) {
            if (fresh.marker.description !== target.before) throw Error('markerStateChanged');
            let writeError;
            try { await this.call(TRACKS + '/' + target.track + '/cycle-markers/' + target.id,
              { description: target.description }, fresh.etag); }
            catch (error) { writeError = error; }
            const after = await this.observe(target, identity);
            if (after.marker.description !== target.description) throw writeError || Error('markerStateChanged');
          }
          result = { key: M.key(target), status: 'named' };
        } catch (error) {
          if (['projectChanged', 'hostContextChanged', 'cloudAccountChanged', 'localToolUpdated', 'oauthLoginRequired'].includes(error.message)) throw error;
          result = { key: M.key(target), status: 'failed', error: error.message };
        }
        results.push(result);
        await onResult(result);
      }
      return results;
    }
  }
  return { Client };
});
