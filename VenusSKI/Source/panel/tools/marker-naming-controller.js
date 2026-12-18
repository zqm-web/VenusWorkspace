(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./marker-naming-model.js') : root.MarkerNaming,
    node ? require('./feishu-sheet-client.js') : root.FeishuSheets,
    node ? require('./marker-description-client.js') : root.MarkerDescriptions,
    node ? require('../js/host-transport.js') : root.VenusHostTransport);
  if (node) module.exports = api; else root.MarkerNamingController = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M, F, D, H) {
  'use strict';
  const { HostTransport } = H;
  const fail = code => { throw new Error(code); };
  const bridgeResult = result => {
    if (result?.error === 'unknown capability') fail('nativeToolBridgeUpdateRequired');
    return M.verified(result);
  };
  const authErrors = new Set(['oauthLoginRequired', 'oauthLoginPending', 'oauthScopeMissing', 'oauthAccountInvalid',
    'oauthTokenRejected', 'oauthRefreshUnknown', 'oauthAuthorizationDenied', 'oauthCallbackInvalid', 'oauthCallbackTimeout',
    'oauthCallbackUnavailable', 'oauthAttemptChanged', 'oauthBrowserFailed', 'oauthCryptoUnavailable', 'oauthLoginCancelled',
    'sessionStoreFailed', 'sessionStoreInvalid', 'sessionInUse', 'cloudAccountChanged', 'appSecretRequired', 'invalidAppId',
    'invalidAppSecret', 'credentialSaveFailed', 'credentialDeleteFailed', 'httpRequestUnknown', 'invalidCloudResponse',
    'oauthTokenResponseInvalid', 'oauthTokenTypeInvalid', 'oauthTokenValueInvalid', 'oauthTokenExpiryInvalid']);
  class Cloud {
    constructor(ipc, options = {}) {
      this.ipc = ipc; this.appId = null; this.sessionId = null; this.account = null; this.busy = false;
      this.loginId = null; this.loginPending = false; this.authEpoch = 0; this.loginDeadline = 0;
      this.localInstance = null; this.localEpoch = 0;
      this.sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
      this.now = options.now || Date.now;
      this.random = options.random || (() => globalThis.crypto.randomUUID());
      this.timeout = options.timeout || 45000; this.loginTimeout = options.loginTimeout || 300000;
      // The page shares one host transport; a caller that owns it passes it in.
      this.hostTransport = options.hostTransport || new HostTransport(ipc, options);
      this.onIdentityChange = null;
    }
    get connected() { return !!(this.appId && this.sessionId && this.account); }
    identity() { return this.connected ? { appId: this.appId, sessionId: this.sessionId } : null; }
    setState(appId, sessionId = null, account = null) {
      const previous = this.identity();
      this.appId = appId; this.sessionId = sessionId; this.account = account;
      if (!M.equal(previous, this.identity())) this.onIdentityChange?.();
    }
    requireSession() {
      if (!this.connected || this.loginPending) fail('oauthLoginRequired');
      return this.identity();
    }
    accept(result, appId, loginId = null, resumeOnly = false) {
      if (result.appId !== appId) fail('invalidCloudResponse');
      if (loginId && result.loginId !== loginId) fail('oauthAttemptChanged');
      if (result.error) {
        if (typeof result.error !== 'string' || (!authErrors.has(result.error) &&
            !/^oauthExchangeHttp[1-5][0-9]{2}Api[0-9]{1,8}$/.test(result.error))) fail('invalidCloudResponse');
        if (!resumeOnly || result.connected !== false || result.loginRequired !== true) fail(result.error);
      }
      if (result.connected === true) {
        const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f]/.test(value);
        if (!valid(result.sessionId) || !valid(result.account?.name) || !valid(result.account?.openId) || !valid(result.account?.tenantKey)) fail('invalidCloudResponse');
        const account = { name: result.account.name, openId: result.account.openId, tenantKey: result.account.tenantKey };
        this.setState(appId, result.sessionId, account); this.loginPending = false; this.loginId = null;
        return { success: true, connected: true, appId, sessionId: result.sessionId, account: { ...account } };
      }
      if (result.connected !== false || (result.loginPending !== true && result.loginRequired !== true) ||
          result.loginPending === true && !loginId) fail('invalidCloudResponse');
      this.setState(appId); this.loginPending = result.loginPending === true;
      if (!this.loginPending) this.loginId = null;
      return { success: true, connected: false, appId, ...(this.loginPending ? { loginPending: true, loginId: this.loginId } : { loginRequired: true }) };
    }
    async invoke(request, instance = this.localInstance, epoch = this.localEpoch, recoverRead = false) {
      if (epoch !== this.localEpoch || instance !== this.localInstance) fail('localToolUpdated');
      let retired = false, retiredInstance = instance;
      const accept = response => {
        retired ||= response?.localRetired === true;
        if (response?.localRetiredInstance !== undefined) {
          if (typeof response.localRetiredInstance !== 'string' || !/^[0-9a-f]{32}$/.test(response.localRetiredInstance)) fail('invalidLocalToolResponse');
          retiredInstance = response.localRetiredInstance;
        }
        return bridgeResult(response);
      };
      try {
        let result = accept(await this.ipc('Local Tool', { toolId: 'feishu', request,
          ...(instance ? { localInstance: instance } : {}) }));
        const until = this.now() + this.timeout;
        let polls = 0;
        while (result.localPending) {
          if (typeof result.localTicket !== 'string' || !result.localTicket) fail('invalidLocalToolResponse');
          if (this.now() >= until) fail('localToolRequestUnknown');
          const localTicket = result.localTicket;
          await this.sleep(polls++ === 0 ? 15 : 150);
          result = accept(await this.ipc('Local Tool', { action: 'poll', localTicket }));
        }
        if (epoch !== this.localEpoch) fail('localToolUpdated');
        if (result.localInstance !== undefined) {
          if (typeof result.localInstance !== 'string' || !/^[0-9a-f]{32}$/.test(result.localInstance)) fail('invalidLocalToolResponse');
          if ((instance && result.localInstance !== instance) ||
              (this.localInstance && result.localInstance !== this.localInstance)) fail('localToolUpdated');
          this.localInstance = result.localInstance;
        }
        return result;
      } catch (error) {
        if ((retired || ['localToolUpdated', 'localToolRequestUnknown', 'invalidLocalToolResponse'].includes(error.message)) &&
            epoch === this.localEpoch && retiredInstance === this.localInstance) {
          const restore = recoverRead && error.message === 'localToolUpdated' && instance &&
            this.connected && !this.busy && !this.loginPending;
          this.localInstance = null; ++this.localEpoch; ++this.authEpoch;
          if (restore) {
            await this.restoreReadSession();
            error.restoredEpoch = this.authEpoch;
            throw error;
          }
          this.loginPending = false; this.loginId = null; this.setState(this.appId);
          try { await this.hostTransport.invalidate(); } catch (_) {}
        }
        throw error;
      }
    }
    async restoreReadSession() {
      const identity = this.identity(), account = this.account, epoch = this.authEpoch;
      this.busy = true;
      try {
        await this.hostTransport.invalidate();
        const resumed = await this.operation({ action: 'connect', appId: identity.appId });
        if (this.authEpoch !== epoch || !resumed.connected || resumed.appId !== identity.appId ||
            resumed.sessionId !== identity.sessionId || resumed.account?.openId !== account.openId ||
            resumed.account?.tenantKey !== account.tenantKey) fail('cloudAccountChanged');
        this.accept(resumed, identity.appId);
      } catch (error) {
        if (this.authEpoch === epoch) this.setState(identity.appId);
        throw error;
      } finally { this.busy = false; }
    }
    async operation(request, recoverRead = false) {
      const epoch = this.localEpoch, initialInstance = this.localInstance;
      const submitted = await this.invoke(request, initialInstance, epoch, recoverRead);
      if (typeof submitted.ticket !== 'string' || !submitted.ticket) fail('invalidCloudResponse');
      const instance = submitted.localInstance ?? initialInstance;
      const until = this.now() + this.timeout;
      let polls = 0;
      while (this.now() < until) {
        await this.sleep(polls++ === 0 ? 15 : 150);
        const result = await this.invoke({ action: 'poll', ticket: submitted.ticket }, instance, epoch, recoverRead);
        if (!result.pending) return result;
      }
      // A write may already have committed. Never retry an unknown request here.
      fail('cloudRequestUnknown');
    }
    async connect(appId, secret = '') {
      if (this.busy || this.loginPending) fail('operationBusy');
      if (!/^cli_[a-zA-Z0-9]+$/.test(appId)) fail('invalidAppId');
      this.busy = true; const epoch = ++this.authEpoch;
      this.loginId = null; this.loginPending = false; this.setState(null);
      try {
        await this.hostTransport.invalidate();
        if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
        const result = await this.operation({ action: 'connect', appId, ...(secret ? { secret } : {}) });
        if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
        return this.accept(result, appId, null, true);
      } finally { secret = ''; this.busy = false; }
    }
    async login(appId = this.appId) {
      if (this.busy || this.loginPending) fail('operationBusy');
      if (!/^cli_[a-zA-Z0-9]+$/.test(appId)) fail('invalidAppId');
      this.busy = true; const epoch = ++this.authEpoch, loginId = this.random();
      this.setState(appId); this.loginId = loginId; this.loginPending = true;
      this.loginDeadline = this.now() + this.loginTimeout;
      try {
        await this.hostTransport.invalidate();
        if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
        const result = await this.operation({ action: 'login', appId, loginId });
        if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
        return this.accept(result, appId, loginId);
      } catch (error) {
        if (epoch === this.authEpoch) {
          this.loginPending = false; this.loginId = null;
          try { await this.operation({ action: 'cancelLogin', appId, loginId }); } catch (_) {}
        }
        throw error;
      } finally { this.busy = false; }
    }
    async authStatus() {
      if (this.busy) fail('operationBusy');
      if (!this.appId) fail('oauthLoginRequired');
      if (this.loginPending && this.now() >= this.loginDeadline) { await this.cancelLogin(); fail('oauthCallbackTimeout'); }
      this.busy = true; const epoch = this.authEpoch, appId = this.appId, loginId = this.loginId;
      try {
        const result = await this.operation({ action: 'authStatus', appId, ...(loginId ? { loginId } : {}) });
        if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
        return this.accept(result, appId, loginId);
      } catch (error) {
        if (epoch === this.authEpoch) {
          this.loginPending = false; this.loginId = null; this.setState(appId);
          await this.hostTransport.invalidate();
          if (loginId) { try { await this.operation({ action: 'cancelLogin', appId, loginId }); } catch (_) {} }
        }
        throw error;
      } finally { this.busy = false; }
    }
    async cancelLogin() {
      const appId = this.appId, loginId = this.loginId;
      if (!loginId) return { success: true, connected: this.connected, appId };
      const epoch = ++this.authEpoch; this.loginPending = false; this.loginId = null; this.setState(appId);
      await this.hostTransport.invalidate();
      if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
      if (appId && loginId) await this.operation({ action: 'cancelLogin', appId, loginId });
      return { success: true, connected: false, appId, loginRequired: true };
    }
    async disconnect() {
      if (this.busy) fail('operationBusy');
      const identity = this.requireSession();
      const epoch = ++this.authEpoch; this.loginPending = false; this.loginId = null; this.setState(identity.appId);
      await this.hostTransport.invalidate();
      if (epoch !== this.authEpoch) fail('oauthAttemptChanged');
      await this.operation({ action: 'disconnect', ...identity });
      return { success: true, connected: false, appId: identity.appId, loginRequired: true };
    }
    async authenticated(action, request, expectedIdentity = null, allowReadRecovery = true) {
      if (this.busy) fail('operationBusy');
      const identity = this.requireSession(), epoch = this.authEpoch;
      if (expectedIdentity && !M.equal(identity, expectedIdentity)) fail('cloudAccountChanged');
      try {
        const result = await this.operation({ ...request, action, ...identity },
          allowReadRecovery && action === 'request' && request.method === 'GET');
        if (epoch !== this.authEpoch || !M.equal(identity, this.identity())) fail('cloudAccountChanged');
        if (result.status === 401) { this.setState(identity.appId); await this.hostTransport.invalidate(); fail('oauthLoginRequired'); }
        return result;
      } catch (error) {
        if (error.message === 'localToolUpdated' && error.restoredEpoch === this.authEpoch &&
            allowReadRecovery && action === 'request' && request.method === 'GET') {
          return this.authenticated(action, request, identity, false);
        }
        if (epoch === this.authEpoch && M.equal(identity, this.identity()) &&
            ['cloudAccountChanged', 'oauthLoginRequired', 'oauthRefreshUnknown', 'oauthAccountInvalid', 'sessionStoreInvalid'].includes(error.message)) {
          this.setState(identity.appId); await this.hostTransport.invalidate();
        }
        throw error;
      }
    }
    async request(request) { return this.authenticated('request', request); }
    async hostRequest(request, expectedIdentity, hostBinding) {
      if (request.method !== 'PATCH') return this.hostTransport.request(request);
      if (this.busy) fail('operationBusy');
      const identity = this.requireSession(), epoch = this.authEpoch;
      if (!expectedIdentity || !M.equal(identity, expectedIdentity)) fail('cloudAccountChanged');
      this.hostTransport.assert(hostBinding);
      const result = await this.hostTransport.request(request, hostBinding);
      if (epoch !== this.authEpoch || !M.equal(identity, this.identity())) fail('cloudAccountChanged');
      return result;
    }
  }
  class Controller {
    constructor(ipc, storage, options = {}) {
      this.ipc = ipc; this.storage = storage; this.cloud = new Cloud(ipc, options);
      this.sheets = new F.Client(request => this.cloud.request(request));
      this.host = new D.Client(request => this.cloud.hostRequest(request), request => {
        const etag = request.precondition?.etag;
        if (typeof etag !== 'string' || !etag || etag === '*') fail('hostPreconditionRequired');
        if (!this.hostWriteSession) fail('hostWriteSessionRequired');
        return this.cloud.hostRequest({ method: 'PATCH', path: request.path,
          body: { description: request.body.description }, ifMatch: etag }, this.hostWriteSession, this.hostWriteBinding);
      });
      const apply = this.host.apply.bind(this.host);
      this.host.apply = async (...args) => {
        if (this.hostWriteSession) fail('operationBusy');
        this.hostWriteSession = this.cloud.requireSession();
        const epoch = this.cloud.authEpoch;
        try {
          this.hostWriteBinding = await this.cloud.hostTransport.binding();
          if (epoch !== this.cloud.authEpoch || !M.equal(this.hostWriteSession, this.cloud.identity())) fail('cloudAccountChanged');
          return await apply(...args);
        } finally { this.hostWriteSession = null; this.hostWriteBinding = null; }
      };
      this.sheet = null; this.markers = null; this.context = null; this.busy = false; this.generation = 0;
      this.cloud.onIdentityChange = () => { this.invalidate(); options.onIdentityChange?.(); };
    }
    get account() {
      return this.cloud.connected ? { appId: this.cloud.appId, tenantKey: this.cloud.account.tenantKey, openId: this.cloud.account.openId } : null;
    }
    invalidate() { this.sheet = null; this.markers = null; this.context = null; ++this.generation; }
    settings() {
      try { const q = JSON.parse(this.storage.getItem('venus_naming_connection') || '{}'); return { appId: q.appId || '', documentUrl: q.documentUrl || '' }; }
      catch (_) { return { appId: '', documentUrl: '' }; }
    }
    async connect(appId, secret, documentUrl) {
      F.documentLink(documentUrl); this.invalidate();
      const result = await this.cloud.connect(appId, secret);
      // Only public configuration is persisted, never passwords or access tokens.
      this.storage.setItem('venus_naming_connection', JSON.stringify({ appId, documentUrl }));
      return result;
    }
    async login() { this.invalidate(); return this.cloud.login(); }
    async authStatus() { return this.cloud.authStatus(); }
    async cancelLogin() { this.invalidate(); return this.cloud.cancelLogin(); }
    async disconnect() { this.invalidate(); return this.cloud.disconnect(); }
    async loadSheet(documentUrl, options = {}) {
      if (this.busy) fail('operationBusy'); this.busy = true;
      const publish = options.publish !== false;
      const generation = publish ? ++this.generation : this.generation;
      if (publish) this.sheet = null;
      try {
        const doc = await this.sheets.resolve(documentUrl);
        const metadata = await this.sheets.call('GET', 'sheets/v3/spreadsheets/' + doc.spreadsheet + '/sheets/query');
        const found = metadata?.sheets?.filter(s => s.sheet_id === doc.sheetId);
        if (!found || found.length !== 1) fail('sheetNotFound');
        const properties = found[0].grid_properties;
        const rows = properties?.row_count, columns = properties?.column_count;
        if (!Number.isSafeInteger(rows) || rows < 1 || !Number.isSafeInteger(columns) || columns < 1) fail('invalidSheetDimensions');
        if (rows > 50000 || columns > 512 || rows * columns > 2000000) fail('sheetTooLarge');
        const values = [];
        // Read the complete declared grid in bounded requests, including blank gaps.
        for (let first = 1; first <= rows; first += 200) {
          if (generation !== this.generation) fail('cloudContextChanged');
          const last = Math.min(first + 199, rows);
          const block = await this.sheets.read(doc, 'A' + first + ':' + F.column(columns - 1) + last);
          if (block.values.length > last - first + 1 || block.values.some(row => !Array.isArray(row) || row.length > columns)) fail('invalidSheetData');
          for (let i = 0; i <= last - first; ++i) values.push(block.values[i] || []);
        }
        const parsed = F.parseRows(values, 1, options.optionalCount === true);
        if (generation !== this.generation) fail('cloudContextChanged');
        const sheet = { ...parsed, doc, metadata: F.normalizeMetadata(found[0]), values, documentUrl };
        if (publish) this.sheet = sheet;
        return M.copy(sheet);
      } finally { this.busy = false; }
    }
    async readMarkers(selectionOnly = false) {
      const previous = this.context;
      this.markers = null;
      this.context = null;
      const generation = this.generation;
      const context = selectionOnly ? await this.host.selection(previous) : await this.host.capture();
      if (generation !== this.generation) fail('cloudAccountChanged');
      this.context = context;
      this.markers = context.tracks.map(track => ({ id: track.id, trackName: track.title || track.name || '标记轨道 ' + track.id,
        markers: context.cycles.filter(marker => marker.track === track.id).map(marker => ({
          id: marker.id, track: marker.track, isCycle: true, selected: marker.selected === true,
          position: marker.start, end: marker.stop, name: marker.description
        })) }));
      return M.copy(this.markers);
    }
  }
  return { Cloud, Controller, HostTransport };
});
