// Page-wide access to Nuendo's HTTP API through the native 'Host Request' bridge.
// The bridge accepts a single owner per page and any invalidation replaces every earlier registration, so the
// page keeps exactly one transport. The project layer creates it; tools receive that instance instead of
// building their own.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VenusHostTransport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const fail = code => { throw new Error(code); };
  const bridgeResult = result => {
    if (result?.error === 'unknown capability') fail('nativeToolBridgeUpdateRequired');
    if (result === true) return result;
    if (!result || result.success !== true) fail(result?.error || 'operationFailed');
    return result;
  };
  class HostTransport {
    constructor(ipc, options = {}) {
      this.ipc = ipc; this.owner = options.owner || globalThis.crypto.randomUUID();
      this.generation = null; this.epoch = 0; this.registration = null;
      this.sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
      this.now = options.now || Date.now; this.timeout = options.timeout || 45000;
    }
    async invalidate() {
      const epoch = ++this.epoch; this.generation = null;
      const pending = (async () => {
        const result = bridgeResult(await this.ipc('Host Request', { action: 'invalidate', owner: this.owner }));
        if (epoch !== this.epoch) fail('hostContextChanged');
        if (result.owner !== this.owner || !Number.isSafeInteger(result.generation) || result.generation < 1) fail('invalidHostBridgeResponse');
        this.generation = result.generation;
        return { owner: this.owner, generation: this.generation };
      })();
      this.registration = pending;
      try { return await pending; } finally { if (this.registration === pending) this.registration = null; }
    }
    async binding() {
      if (this.registration) return this.registration;
      if (this.generation === null) return this.invalidate();
      return { owner: this.owner, generation: this.generation };
    }
    assert(binding) {
      if (!binding || this.registration || binding.owner !== this.owner || binding.generation !== this.generation) fail('hostContextChanged');
    }
    async request(request, pinned) {
      const binding = pinned || await this.binding(); this.assert(binding);
      try {
        const submitted = bridgeResult(await this.ipc('Host Request', { ...request, action: 'hostRequest', ...binding }));
        this.assert(binding);
        if (typeof submitted.ticket !== 'string' || !submitted.ticket) fail('invalidHostBridgeResponse');
        const until = this.now() + this.timeout;
        let polls = 0;
        while (this.now() < until) {
          // Each poll is a trip to Nuendo's main thread: ask quickly at first, then less often for slow answers.
          await this.sleep(Math.min(8 * 2 ** polls++, 100)); this.assert(binding);
          const result = bridgeResult(await this.ipc('Host Request', { action: 'poll', ticket: submitted.ticket, ...binding }));
          this.assert(binding);
          if (!result.pending) return result;
        }
        fail('hostRequestUnknown');
      } catch (error) {
        if (error.message === 'hostContextChanged' && this.generation === binding.generation) { this.generation = null; ++this.epoch; }
        throw error;
      }
    }
  }
  return { HostTransport };
});
