(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MarkerNaming = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const copy = value => JSON.parse(JSON.stringify(value));
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
  const fail = code => { throw Error(code); };
  function verified(result) {
    if (result === true) return result;
    if (!result || result.success !== true) fail(result?.error || 'operationFailed');
    return result;
  }
  function names(base, count) {
    if (typeof base !== 'string' || !base.trim() || base !== base.trim() || /[\x00-\x1f\x7f]/.test(base)) fail('sampleNameRequired');
    if (!Number.isSafeInteger(count) || count < 1 || count > 10000) fail('sampleCountRequired');
    return Array.from({ length: count }, (_, i) => base + (count > 1 ? '_' + String(i + 1).padStart(2, '0') : ''));
  }
  function identity(context) {
    if (!context?.revision?.uuid) fail('invalidProjectIdentity');
    return { project: context.revision.uuid, path: context.project?.projectPath ?? null };
  }
  function key(marker) {
    if (![marker?.track, marker?.id].every(value => Number.isSafeInteger(value) && value >= 0)) fail('invalidMarkerId');
    return marker.track + ':' + marker.id;
  }
  function indexed(markers) {
    if (!Array.isArray(markers)) fail('invalidMarkers');
    const result = new Map();
    for (const marker of markers) {
      const id = key(marker);
      if (result.has(id)) fail('invalidMarkerId');
      if (!Number.isFinite(marker.start) || !Number.isFinite(marker.stop) || marker.stop <= marker.start || typeof marker.description !== 'string') fail('invalidCycleMarker');
      result.set(id, marker);
    }
    return result;
  }
  function plan(context, base, keys, previous = []) {
    const labels = names(base, keys.length), markers = indexed(context.cycles);
    if (new Set(keys).size !== keys.length) fail('invalidMarkerId');
    let members = keys.map(id => markers.get(id) || fail('markerMissing'));
    const saved = previous.filter(record => keys.includes(key(record.target)));
    const ordinals = new Map(saved.map(record => [key(record.target), record.target.ordinal]));
    if (saved.length === keys.length && new Set(ordinals.values()).size === keys.length &&
        saved.every(record => record.total === keys.length && Number.isInteger(record.target.ordinal) && record.target.ordinal >= 1 && record.target.ordinal <= keys.length)) {
      members.sort((a, b) => ordinals.get(key(a)) - ordinals.get(key(b)));
    } else members.sort((a, b) => a.start - b.start || a.track - b.track || a.id - b.id);
    return members.map((marker, i) => ({ track: marker.track, id: marker.id, ordinal: i + 1,
      before: marker.description, description: labels[i] }));
  }
  return { copy, equal, verified, names, identity, key, indexed, plan };
});
