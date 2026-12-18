(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./marker-naming-model.js') : root.MarkerNaming);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MarkerNamingService = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M) {
  'use strict';
  const STORE = 'venus_marker_naming_links_v1', LEGACY = 'venus_marker_naming_v2';
  const keyColumn = sheet => (sheet.values[sheet.headerRow - 1] || []).indexOf('VenusSound 关联ID');
  const recordKey = (project, target) => JSON.stringify([project, M.key(target)]);
  class Service {
    constructor(controller, storage, lock) { this.c = controller; this.storage = storage; this.lock = lock; this.busy = false; }
    state() {
      const saved = this.storage.getItem(STORE);
      if (saved) {
        const state = JSON.parse(saved);
        if (state.schema !== 1 || !Array.isArray(state.links)) throw Error('invalidSavedState');
        return state;
      }
      const state = { schema: 1, links: [] }, raw = this.storage.getItem(LEGACY);
      if (!raw) return state;
      // The original journal stays untouched, including unfinished sheet operations.
      const old = JSON.parse(raw);
      for (const binding of Object.values(old.bindings || {})) {
        if (!binding.account || !binding.identity || !Array.isArray(binding.markers)) continue;
        const project = { project: binding.identity.project, path: binding.identity.path ?? null };
        for (const member of binding.markers) state.links.push({
          project, source: { account: binding.account, doc: binding.doc, url: binding.url,
            rowKey: binding.key, name: binding.base, count: binding.count }, total: binding.count,
          target: { track: binding.identity.track, id: member.id, ordinal: member.ordinal,
            description: member.description, before: member.description }, status: 'named'
        });
      }
      this.save(state);
      return state;
    }
    save(state) {
      const raw = JSON.stringify(state);
      this.storage.setItem(STORE, raw);
      if (this.storage.getItem(STORE) !== raw) throw Error('stateNotPersisted');
    }
    account() { if (!this.c.account) throw Error('userLoginRequired'); return M.copy(this.c.account); }
    assertAccount(account) { if (!M.equal(this.account(), account)) throw Error('cloudAccountChanged'); }
    source(row) {
      const sheet = this.c.sheet;
      if (!sheet || !row) throw Error('readBeforeNaming');
      return { account: this.account(), doc: M.copy(sheet.doc), url: sheet.documentUrl,
        row: row.row, rowKey: row.cells[keyColumn(sheet)] || null, name: row.name, count: row.count };
    }
    matches(link, row) {
      const sheet = this.c.sheet;
      return row && sheet && this.c.context && M.equal(link.source.account, this.c.account) && M.equal(link.source.doc, sheet.doc) &&
        M.equal(link.project, M.identity(this.c.context)) && (link.source.rowKey
          ? row.cells[keyColumn(sheet)] === link.source.rowKey
          : row.row === link.source.row && row.name === link.source.name);
    }
    records(row) { return row ? this.state().links.filter(link => this.matches(link, row)).sort((a,b) => a.target.ordinal - b.target.ordinal) : []; }
    preview(row, keys) { return M.plan(this.c.context, row.name, keys, this.records(row)); }
    async exclusive(task) {
      if (this.busy) throw Error('operationBusy');
      if (!this.lock) throw Error('exclusiveStorageUnavailable');
      this.busy = true;
      try { return await this.lock(task); } finally { this.busy = false; }
    }
    async execute(rowNumber, keys, acceptCount = false) {
      keys = [...keys];
      return this.exclusive(async () => {
        const row = this.c.sheet?.rows.find(item => item.row === rowNumber), source = this.source(row);
        if (String(row.count ?? '').trim() && Number(row.count) !== keys.length && !acceptCount) throw Error('sampleCountMismatch');
        const context = M.copy(this.c.context), targets = this.preview(row, keys), project = M.identity(context);
        const state = this.state();
        const replacing = new Set(targets.map(target => recordKey(project, target)));
        state.links = state.links.filter(link => !replacing.has(recordKey(link.project, link.target)));
        const records = targets.map(target => ({ source, project, target, total: targets.length, status: 'pending' }));
        state.links.push(...records); this.save(state);
        const result = await this.apply(state, records, context);
        return result;
      });
    }
    async retry(rowNumber) {
      return this.exclusive(async () => {
        const row = this.c.sheet?.rows.find(item => item.row === rowNumber), state = this.state();
        if (!row) throw Error('rowMissing');
        const records = state.links.filter(link => this.matches(link, row) && link.status !== 'named');
        if (!records.length) return [];
        const context = this.c.context;
        if (records.some(record => !M.equal(record.project, M.identity(context)))) throw Error('projectChanged');
        return this.apply(state, records, context);
      });
    }
    async apply(state, records, context) {
      const account = records[0].source.account;
      this.assertAccount(account);
      try {
        return await this.c.host.apply(context, records.map(record => record.target), async result => {
          this.assertAccount(account);
          const record = records.find(item => M.key(item.target) === result.key);
          record.status = result.status;
          if (result.status === 'named' && this.c.context && M.equal(record.project, M.identity(this.c.context))) {
            const marker = this.c.context.cycles.find(item => M.key(item) === result.key);
            if (marker) marker.description = record.target.description;
          }
          if (result.error) record.error = result.error; else delete record.error;
          this.save(state);
        });
      } catch (error) {
        for (const record of records.filter(item => item.status !== 'named')) { record.status = 'failed'; record.error = error.message; }
        this.save(state); throw error;
      }
    }
  }
  return { Service, STORE };
});
