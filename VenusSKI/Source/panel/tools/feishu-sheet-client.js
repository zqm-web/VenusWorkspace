(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FeishuSheets = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const fail = code => { throw new Error(code); };
  const allowedScopes = new Set(['wiki:wiki', 'wiki:wiki:readonly', 'wiki:node:read',
    'sheets:spreadsheet', 'sheets:spreadsheet:readonly', 'sheets:spreadsheet:read', 'sheets:spreadsheet:write']);
  function responseError(status, payload) {
    const apiCode = Number.isSafeInteger(payload?.code) && payload.code !== 0 ? payload.code : null;
    let code = 'feishuHttpError';
    if (status === 401) code = 'feishuSessionExpired';
    else if (status === 429) code = 'feishuRateLimited';
    else if (status >= 500) code = 'feishuServiceUnavailable';
    else if (apiCode === 99991672) code = 'feishuScopeRequired';
    else if (status === 403 || apiCode === 131006) code = 'feishuDocumentForbidden';
    else if (apiCode !== null) code = 'feishuApiError';
    else if (status >= 200 && status < 300) code = 'invalidFeishuResponse';
    const error = new Error(code);
    error.status = status;
    if (apiCode !== null) error.apiCode = apiCode;
    const rejectedCodes = new Set([90201,90202,90204,90206,90211,90212,90213,90214,90215,90218,90219,90222,90223,90224,90226,90227,90229,99991672]);
    error.outcome = status < 500 && ([400,401,403,404,405,413,422,429].includes(status) || rejectedCodes.has(apiCode)) ? 'rejected' : 'unknown';
    if (code === 'feishuScopeRequired') {
      const violations = payload?.error?.permission_violations;
      error.requiredScopes = Array.isArray(violations) ? [...new Set(violations
        .filter(item => item?.type === 'action_scope_required' && allowedScopes.has(item.subject))
        .map(item => item.subject))] : [];
    }
    // Never retain service messages, raw response bodies, URLs or credentials on errors.
    return error;
  }
  const token = value => { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) fail('invalidDocumentId'); return value; };
  const column = index => {
    if (!Number.isInteger(index) || index < 0 || index > 16383) fail('invalidColumn');
    let result = '';
    for (++index; index; index = Math.floor((index - 1) / 26)) result = String.fromCharCode(65 + (index - 1) % 26) + result;
    return result;
  };
  function documentLink(value) {
    let url; try { url = new URL(value); } catch (_) { fail('invalidDocumentUrl'); }
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.feishu.cn') || url.username || url.password) fail('invalidDocumentUrl');
    const match = /^\/(wiki|sheets)\/([a-zA-Z0-9_-]+)\/?$/.exec(url.pathname);
    if (!match) fail('invalidDocumentUrl');
    return { kind: match[1], token: token(match[2]), sheetId: token(url.searchParams.get('sheet')) };
  }
  function text(cell) {
    if (cell == null) return '';
    if (typeof cell === 'string' || typeof cell === 'number') return String(cell);
    // Do not turn formulas, rich objects or merged-cell placeholders into invented values.
    fail('unsupportedCellValue');
  }
  function parseRows(values, firstRow = 1, optionalCount = false) {
    if (!Array.isArray(values) || values.some(row => !Array.isArray(row))) fail('invalidSheetData');
    // Exact aliases support the bilingual headers in the requirement sheet.
    // Whitespace normalization applies only to headers, never sound names.
    const aliases = new Map([
      ['样本名称', 'name'], ['样本名称 sample name', 'name'],
      ['样本数量', 'count'], ['样本数量 numbers', 'count'],
      ['事件名', 'event'], ['事件名 action name', 'event']
    ]);
    const candidates = [];
    values.forEach((row, index) => {
      const cells = row.map(cell => { try { return aliases.get(text(cell).trim().replace(/\s+/g, ' ').toLowerCase()) || ''; } catch (_) { return ''; } });
      if (cells.includes('name') && (optionalCount || cells.includes('count'))) {
        if (['name', 'count', 'event'].some(key => cells.filter(c => c === key).length > 1)) fail('ambiguousHeaders');
        candidates.push({ index, name: cells.indexOf('name'), count: cells.indexOf('count'), event: cells.indexOf('event') });
      }
    });
    if (candidates.length !== 1) fail('headersNotUnique');
    const header = candidates[0];
    return { columns: { name: header.name, count: header.count, event: header.event }, headerRow: firstRow + header.index,
      rows: values.slice(header.index + 1).map((cells, index) => ({ row: firstRow + header.index + 1 + index,
        name: text(cells[header.name]), count: text(cells[header.count]), event: header.event < 0 ? '' : text(cells[header.event]), cells })) };
  }
  function normalizeMetadata(metadata) {
    const rows = metadata?.grid_properties?.row_count, columns = metadata?.grid_properties?.column_count;
    if (!Number.isSafeInteger(rows) || rows < 1 || !Number.isSafeInteger(columns) || columns < 1) fail('invalidSheetDimensions');
    const raw = metadata.merges ?? [];
    if (!Array.isArray(raw)) fail('invalidMergeMetadata');
    // Feishu v3 reports inclusive end indices. Convert exactly once at the API
    // boundary; all internal consumers use zero-based, half-open rectangles.
    const merges = raw.map(merge => {
      if (!merge || typeof merge !== 'object' || Array.isArray(merge)) fail('invalidMergeMetadata');
      const { start_row_index: r0, end_row_index: r1, start_column_index: c0, end_column_index: c1 } = merge;
      if (![r0, r1, c0, c1].every(Number.isSafeInteger) || r0 < 0 || c0 < 0 || r1 < r0 || c1 < c0 || r1 >= rows || c1 >= columns) fail('invalidMergeMetadata');
      return { start_row_index: r0, end_row_index: r1 + 1, start_column_index: c0, end_column_index: c1 + 1 };
    });
    return { ...metadata, grid_properties: { ...metadata.grid_properties }, merges };
  }
  class Client {
    // The injected authenticated transport owns credentials, CORS and connection state.
    // It returns {status, body}; it must not retry writes or follow redirects with credentials.
    constructor(request) { if (typeof request !== 'function') fail('feishuAuthorizationRequired'); this.request = request; }
    async call(method, path, body) {
      const response = await this.request({ method, path: '/open-apis/' + path, ...(body === undefined ? {} : { body }) });
      if (!response || !Number.isInteger(response.status) || response.status < 100 || response.status > 599) fail('feishuHttpError');
      let payload = response.body;
      if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (_) { payload = null; } }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) payload = null;
      if (response.status < 200 || response.status >= 300 || payload?.code !== 0) throw responseError(response.status, payload);
      return payload.data;
    }
    async resolve(link) {
      const doc = documentLink(link);
      if (doc.kind === 'sheets') return { spreadsheet: doc.token, sheetId: doc.sheetId };
      const data = await this.call('GET', 'wiki/v2/spaces/get_node?token=' + encodeURIComponent(doc.token));
      if (data?.node?.obj_type !== 'sheet') fail('notASpreadsheet');
      return { spreadsheet: token(data.node.obj_token), sheetId: doc.sheetId };
    }
    async read(doc, a1) {
      if (typeof a1 !== 'string' || !/^[A-Z]+[1-9]\d*:[A-Z]+[1-9]\d*$/.test(a1)) fail('invalidRange');
      const range = token(doc.sheetId) + '!' + a1;
      const data = await this.call('GET', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/values/' + encodeURIComponent(range));
      if (!data?.valueRange || !Array.isArray(data.valueRange.values)) fail('invalidSheetData');
      return data.valueRange;
    }
    async writeNames(doc, columns, rows) {
      if (!Array.isArray(rows) || !rows.length || columns.name === columns.count) fail('invalidWrite');
      column(columns.name); column(columns.count);
      const valueRanges = [], seen = new Set();
      for (const row of rows) {
        if (!Number.isInteger(row.row) || row.row < 1 || seen.has(row.row) || typeof row.name !== 'string' || !row.name.trim() || !Number.isSafeInteger(row.count) || row.count < 1) fail('invalidWrite');
        seen.add(row.row);
        for (const [index, value] of [[columns.name, row.name], [columns.count, row.count]]) {
          const cell = column(index) + row.row;
          valueRanges.push({ range: token(doc.sheetId) + '!' + cell + ':' + cell, values: [[value]] });
        }
      }
      return this.call('POST', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/values_batch_update', { valueRanges });
    }
    async insertBelow(doc, row, number, totalRows) {
      if (!Number.isInteger(row) || row < 1 || !Number.isInteger(number) || number < 1) fail('invalidInsertion');
      if (row === totalRows) return this.call('POST', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/dimension_range', {
        dimension: { sheetId: token(doc.sheetId), majorDimension: 'ROWS', length: number }
      });
      return this.call('POST', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/insert_dimension_range', {
        dimension: { sheetId: token(doc.sheetId), majorDimension: 'ROWS', startIndex: row, endIndex: row + number }, inheritStyle: 'BEFORE'
      });
    }
    async rename(doc, columnIndex, row, value) {
      if (!Number.isInteger(row) || row < 1 || typeof value !== 'string' || !value.trim()) fail('invalidWrite');
      const cell = column(columnIndex) + row;
      return this.call('POST', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/values_batch_update', {
        valueRanges: [{ range: token(doc.sheetId) + '!' + cell + ':' + cell, values: [[value]] }]
      });
    }
    async writeCells(doc, entries) {
      if (!Array.isArray(entries) || !entries.length) fail('invalidWrite');
      const cells = new Set();
      const valueRanges = entries.map(entry => {
        if (!Number.isSafeInteger(entry.row) || entry.row < 1 || !['string', 'number'].includes(typeof entry.value)) fail('invalidWrite');
        const cell = column(entry.column) + entry.row; if (cells.has(cell)) fail('invalidWrite'); cells.add(cell);
        return { range: token(doc.sheetId) + '!' + cell + ':' + cell, values: [[entry.value]] };
      });
      return this.call('POST', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/values_batch_update', { valueRanges });
    }
    async hideColumn(doc, index) {
      column(index);
      return this.call('PUT', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/dimension_range', {
        dimension: { sheetId: token(doc.sheetId), majorDimension: 'COLUMNS', startIndex: index, endIndex: index + 1 },
        dimensionProperties: { visible: false }
      });
    }
    async insertColumn(doc, index) {
      column(index);
      return this.call('POST', 'sheets/v2/spreadsheets/' + token(doc.spreadsheet) + '/dimension_range', {
        dimension: { sheetId: token(doc.sheetId), majorDimension: 'COLUMNS', length: 1 }
      });
    }
  }
  return { Client, documentLink, column, text, parseRows, normalizeMetadata };
});
