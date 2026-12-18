function createSheetNaming(controller, selectRow, canRead, errorText) {
  const byId = name => document.getElementById('sheet-naming-' + name);
  const frame = byId('frame'), card = byId('card'), source = byId('source');
  const visible = () => card.classList.contains('on') && document.getElementById('tabp-tools').classList.contains('on');
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let shown = false, currentSheet = null, url = '', last = '', timer, inFlight, settling, generation = 0;
  let interacting = false;
  let wikiPath = null;
  let previousSheet = null;
  function clear(message) {
    if (last) selectRow(null);
    last = '';
    source.textContent = message;
  }
  function mount() {
    const next = visible();
    const visibilityChanged = shown !== next;
    if (visibilityChanged) {
      shown = next;
      selectRow(null);
    }
    // A hidden tool keeps its editor until the underlying sheet is invalidated.
    const sheet = controller.sheet;
    const keepEditor = sheet && sheet === currentSheet;
    if (!visibilityChanged && sheet === currentSheet) return;
    ++generation;
    interacting = false;
    clearTimeout(timer);
    clear('点选原表中的样本名称');
    if (!keepEditor) {
      currentSheet = null;
      previousSheet = null;
      wikiPath = null;
      if (frame.hasAttribute('src')) frame.removeAttribute('src');
    }
    if (!shown || !sheet) return;
    if (keepEditor) {
      schedule(generation, 0, true);
      return;
    }
    currentSheet = sheet;
    const target = new URL(sheet.documentUrl);
    // loadSheet already resolved the configured wiki node to this spreadsheet.
    if (target.pathname.startsWith('/wiki/')) wikiPath = target.pathname.replace(/\/$/, '');
    target.pathname = '/sheets/' + sheet.doc.spreadsheet;
    target.search = new URLSearchParams({sheet:sheet.doc.sheetId});
    target.hash = '';
    url = target.href;
    frame.title = 'VenusSheet-' + crypto.randomUUID().replaceAll('-', '');
    frame.src = url;
    schedule(generation, 100);
  }
  async function read(sheet = currentSheet) {
    const expected = new URL(url);
    expected.searchParams.set('sheet', sheet.doc.sheetId);
    let result = MarkerNaming.verified(await callIPC('Local Tool', {toolId:'sheet-picker',
      request:{action:'selection', frame:frame.title, url:expected.href, title:sheet.metadata.title, wikiPath}}));
    const until = performance.now() + 5200;
    while (result.localPending) {
      if (!result.localTicket || performance.now() >= until) throw Error('ipc_timeout');
      await delay(20);
      result = MarkerNaming.verified(await callIPC('Local Tool', {action:'poll', localTicket:result.localTicket}));
    }
    return result;
  }
  async function capture(epoch) {
    let sheet = currentSheet;
    let pick = await read();
    if (epoch !== generation || !visible() || controller.sheet !== sheet) return;
    if (pick.state === 'verifyWiki' && /^\/wiki\/[A-Za-z0-9_-]+$/.test(pick.path)) {
      clear('正在核对原表');
      const link = new URL(url);
      link.pathname = pick.path;
      link.searchParams.set('sheet', sheet.doc.sheetId);
      const doc = await controller.sheets.resolve(link.href);
      if (epoch !== generation || !visible() || controller.sheet !== sheet) return;
      if (doc.spreadsheet !== sheet.doc.spreadsheet || doc.sheetId !== sheet.doc.sheetId) {
        clear('请选择已连接的飞书原表'); return;
      }
      wikiPath = pick.path;
      pick = await read();
      if (epoch !== generation || !visible() || controller.sheet !== sheet) return;
    }
    if (pick.state === 'sheetChanged' && /^[A-Za-z0-9_-]{1,128}$/.test(pick.sheetId)) {
      clear('正在读取当前工作表');
      const target = new URL(sheet.documentUrl);
      target.searchParams.set('sheet', pick.sheetId);
      const next = previousSheet?.doc.sheetId === pick.sheetId ? previousSheet :
        await controller.loadSheet(target.href, {publish:false, optionalCount:true});
      if (epoch !== generation || !visible() || controller.sheet !== sheet) return;
      if (next.doc.spreadsheet !== sheet.doc.spreadsheet || next.doc.sheetId !== pick.sheetId) {
        clear('请选择已连接的飞书原表'); return;
      }
      // The user can switch tabs again while Feishu is returning the new rows.
      pick = await read(next);
      if (epoch !== generation || !visible() || controller.sheet !== sheet) return;
      if (pick.state !== 'cell' && pick.state !== 'noCell') return;
      previousSheet = sheet;
      controller.sheet = currentSheet = sheet = next;
    }
    const match = /^([A-Z]+)([1-9]\d*)$/.exec(pick.address || '');
    if (pick.state !== 'cell' || !match || match[1] !== FeishuSheets.column(sheet.columns.name) ||
        Number(match[2]) <= sheet.headerRow || !pick.name?.trim()) {
      clear(pick.state === 'login' ? '请在原表中登录飞书' : pick.state === 'loading' ? '正在加载飞书原表' :
        pick.state === 'wrongDocument' ? '请选择已连接的飞书原表' : pick.state === 'wrongSheet' ?
        '请选择工作表「' + sheet.metadata.title + '」' : '点选原表中的样本名称');
      return;
    }
    const key = JSON.stringify([sheet.doc.sheetId, pick.address, pick.name]);
    if (last === key) return;
    clear('正在读取 ' + pick.address);
    const number = Number(match[2]);
    const end = FeishuSheets.column(sheet.metadata.grid_properties.column_count - 1);
    const data = await controller.sheets.read(sheet.doc, 'A' + number + ':' + end + number);
    if (epoch !== generation || !visible() || controller.sheet !== sheet) return;
    const cells = data.values[0];
    if (!cells || FeishuSheets.text(cells[sheet.columns.name]) !== pick.name) {
      clear('等待飞书保存当前名称'); return;
    }
    const row = {row:number, cells, name:pick.name, count:FeishuSheets.text(cells[sheet.columns.count]),
      event:sheet.columns.event < 0 ? '' : FeishuSheets.text(cells[sheet.columns.event])};
    const index = sheet.rows.findIndex(item => item.row === number);
    if (index < 0) sheet.rows.push(row); else sheet.rows[index] = row;
    sheet.values[number - 1] = cells;
    last = key;
    source.textContent = pick.address + ' · ' + row.name;
    selectRow(number);
  }
  async function sample() {
    if (!currentSheet || !visible()) return;
    if (inFlight) return inFlight;
    const epoch = generation;
    inFlight = capture(epoch).catch(error => {
      if (epoch === generation) clear(errorText(error));
    }).finally(() => { inFlight = null; });
    return inFlight;
  }
  function schedule(epoch, ms, readOnReturn = false) {
    timer = setTimeout(async () => {
      if (epoch !== generation) return;
      if ((interacting || readOnReturn) && canRead() && !inFlight && document.visibilityState !== 'hidden') {
        await sample();
        readOnReturn = false;
      }
      if (epoch === generation) schedule(epoch, 320, readOnReturn);
    }, ms);
  }
  function enter() {
    if (!visible() || !currentSheet || document.activeElement !== frame) return;
    interacting = true;
    if (canRead()) sample();
  }
  function leave() {
    if (!interacting) return;
    interacting = false;
    const epoch = generation;
    settling = (async () => {
      if (inFlight) await inFlight;
      if (epoch === generation && canRead()) await sample();
    })();
  }
  frame.addEventListener('pointerenter', enter);
  frame.addEventListener('load', () => { if (canRead()) sample(); });
  frame.addEventListener('pointerleave', leave);
  window.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement === frame) enter();
  }, 0));
  document.addEventListener('pointerdown', leave, true);
  document.addEventListener('focusin', event => { if (event.target !== frame) leave(); });
  async function confirm() {
    const expected = last;
    if (!expected) return false;
    if (settling) await settling;
    if (inFlight) await inFlight;
    return visible() && !!currentSheet && expected === last;
  }
  window.addEventListener('pagehide', () => { ++generation; clearTimeout(timer); });
  return {card, visible, mount, confirm};
}
