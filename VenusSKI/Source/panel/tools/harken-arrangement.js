(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const ROOT = 'Layers';
  let state = null, failures = 0, timer = null, loading = null;
  let active = window === window.parent;
  let picked = new Set(), anchor = null, filter = '';
  let editing = null;                 // {target, kind, group, action, platforms, retry}
  // platforms null means every platform of the open Harken project.
  let remembered = {target:null, kind:'sound', group:'', action:true, platforms:null};
  let expanded = new Set([ROOT]), treeQuery = '';
  let desired = null, writing = false; // export checks the user asked for but the host has not confirmed yet
  let checkContext = null;
  let notice = null, busy = false, assigning = false;
  let projectOpen = false;            // the Harken project section shows only while the user has it open
  const embedded = window !== window.parent;   // inside the Nuendo panel, which owns the receiver process
  let receiverOpen = false, stopAsked = 0;     // stopAsked: when the panel was last asked to switch the receiver off
  let lastContextKey = null;
  const painted = {};

  const errors = {
    mixdownWindowClosed:'请先打开 Nuendo 的「导出音频缩混」窗口。',
    selectionChanged:'Nuendo 里的勾选刚刚变了，已按最新状态显示。',
    projectOrTrackChanged:'工程或标记轨已改变，已按最新状态显示。',
    hostTransportBusy:'Nuendo 正在处理其他操作，请稍后再试。',
    ambiguousMarkerTrack:'几条标记轨的编号相同，认不出缩混窗口显示的是哪一条。请在下面点一下缩混窗口里显示的那条，之后这个 npr 会记住。',
    invalidMarkerIds:'所选标记已不在缩混窗口的列表里。',
    emptySelectionNeedsPluginUpdate:'全部取消需要新版 VenusSKI 插件，重启 Nuendo 后可用；现在可以直接在 Nuendo 缩混窗口里取消。',
    nuendoUnavailable:'没有连接到 Nuendo。',
    noActiveProject:'Nuendo 里没有打开的工程。'
  };
  const syncUnavailable = '勾选同步暂不可用。请直接在 Nuendo「导出音频缩混」窗口勾选要导出的标记；编排和交付不受影响。';
  for (const reason of ['unrecognizedHostBuild', 'wrongHost', 'windowRegistryUnavailable', 'windowBindingMismatch',
    'controllerMismatch', 'markerPropertiesUnavailable', 'hostReadFailed', 'invalidHostTransport',
    'hostTransportUnavailable', 'hostSelectionUnavailable']) errors[reason] = syncUnavailable;
  const describe = value => errors[value] || (typeof value === 'string' && value) || '操作没有完成，请重试。';

  const markers = () => state?.markers || [];
  const serverChecked = () => markers().filter(m => m.checked).map(m => m.id);
  const isChecked = m => desired ? desired.has(m.id) : m.checked;
  const writable = () => !!state?.mixdown?.writable;
  const harken = () => state?.harken?.project || null;
  const containers = () => state?.harken?.containers || [];
  const platforms = () => state?.harken?.platforms || [];
  const others = () => state?.harken?.others || [];
  const fileName = path => String(path || '').split(/[\\/]/).pop().replace(/\.hsp$/i, '');
  const modeText = h => !h?.project ? '' : h.project.mode === 'studio' ? 'Studio 已打开这个工程，直接写入 Studio。' :
    h.project.mode === 'background' ? '正在后台处理这个工程，处理完会关闭；这期间 Studio 打不开它。' :
    'Studio 没打开这个工程，导出时在后台打开写入、保存、打包后关闭。位置列表读取于 ' + clock(h.project.seenAt) + '。';
  const platformName = id => platforms().find(p => p.id === id)?.name || '已删除的平台';
  // Same rule as the receiver: English letters, digits and underscores, starting with a letter.
  const eventName = name => { const body = String(name).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); return /[A-Za-z0-9]/.test(body) ? 'Play_' + body : ''; };
  const context = () => ({projectPath:state.nuendo.projectPath, trackKey:state.track.key});
  const sameSet = (a, b) => a.size === b.length && b.every(id => a.has(id));
  const clock = seconds => {
    if (!seconds) return '';
    const d = new Date(seconds * 1000), pad = n => String(n).padStart(2, '0');
    const time = pad(d.getHours()) + ':' + pad(d.getMinutes());
    return d.toDateString() === new Date().toDateString() ? time : pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time;
  };
  const once = (key, value, paint) => { const k = JSON.stringify(value); if (painted[key] !== k) { painted[key] = k; paint(); } };

  async function api(path, body) {
    const response = await fetch(path, {
      method:body ? 'POST' : 'GET', cache:'no-store', signal:AbortSignal.timeout(body ? 15000 : 8000),
      headers:body ? {'Content-Type':'application/json'} : undefined, body:body ? JSON.stringify(body) : undefined
    });
    const value = await response.json();
    if (!response.ok || value.success === false) throw new Error(value.error || response.statusText);
    return value;
  }
  function say(message, bad = false) {
    notice = message ? {message, bad, until:Date.now() + (bad ? 12000 : 6000)} : null;
    renderNotice();
  }
  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const next = await api('/state');
        state = next; failures = 0;
      } catch { failures++; }
      loading = null;
      render();
    })();
    return loading;
  }
  function schedule() {
    clearTimeout(timer);
    if (active && !document.hidden) timer = setTimeout(async () => { await load(); schedule(); }, failures ? 1500 : state?.harken?.syncing ? 150 : 700);
  }
  async function act(path, body, done) {
    if (busy) return;
    busy = true; render();
    try { await api(path, body); done?.(); }
    catch (e) { say(describe(e.message), true); }
    busy = false;
    await load();
  }

  // -- export checks: shown at once, written in the background ----------------
  function setChecks(next, announce) {
    if (!writable()) return false;
    if (!checkContext) checkContext = context();
    desired = next; render(); pump(announce);
    return true;
  }
  async function pump(announce) {
    if (writing) return;
    writing = true;
    const announcedContext = checkContext;
    while (desired && !sameSet(desired, serverChecked())) {
      const want = [...desired], origin = checkContext;
      try {
        await api('/selection', {...origin, expected:serverChecked(), selected:want});
        await load();
        if (origin === checkContext && desired && sameSet(desired, want)) desired = null;
      } catch (e) {
        if (origin === checkContext) {
          desired = null;
          say(describe(e.message), true);
          announce = null;
        }
        await load();
      }
    }
    desired = null;
    if (announce && announcedContext === checkContext) say(announce);
    writing = false; render();
  }

  // -- rendering ---------------------------------------------------------------
  function chip(id, level, label, title) {
    const node = $(id);
    node.className = level; node.title = title || '';
    if (node.lastElementChild.textContent !== label) node.lastElementChild.textContent = label;
  }
  function renderStatus() {
    if (!state || failures >= 3) {
      chip('st-receiver', failures ? 'bad' : '', failures ? '没有响应' : '连接中', '编排页面读不到接收程序的状态。');
      if (!state) return;
    } else if (state.standby) chip('st-receiver', 'warn', '等待上一次收尾', '上一个接收程序还在处理已收到的文件。');
    else chip('st-receiver', state.receiver?.draining ? 'warn' : 'ok', state.receiver?.draining ? '正在收尾' : '运行中', '版本 ' + (state.receiver?.version || ''));
    if (state.standby) return;
    const n = state.nuendo || {}, m = state.mixdown || {};
    if (!n.connected) chip('st-mixdown', 'bad', n.error === 'noActiveProject' ? 'Nuendo 未打开工程' : '未连接 Nuendo', describe(n.error));
    else if (m.error) chip('st-mixdown', 'warn', '勾选同步不可用', syncUnavailable);
    else if (!m.open) chip('st-mixdown', '', '未打开', '打开 Nuendo「导出音频缩混」后可同步勾选并预览本次导出。');
    else if (!m.writable) chip('st-mixdown', 'warn', '标记轨待确认', errors.ambiguousMarkerTrack);
    else chip('st-mixdown', 'ok', '已打开 · 勾选同步中', '');
    chip('st-gac', state.gac?.connected ? 'ok' : 'warn', state.gac?.connected ? '已连接' : '未连接',
      state.gac?.connected ? '' : (state.gac?.error || '还没有连上 Nuendo 的 Game Audio Connect。'));
    const h = state.harken || {};
    const more = others().length && h.project?.mode === 'studio' ? others().length : 0;
    const where = {studio:'Studio', background:'后台处理中', closed:'Studio 未打开'}[h.project?.mode] || '';
    if (h.saveError) chip('st-harken', 'bad', '保存失败', h.saveError);
    else if (h.syncError) chip('st-harken', 'warn', '同步失败', h.syncError);
    else if (h.syncing) chip('st-harken', '', (h.project?.name || fileName(h.assigned)) + ' · 同步中', h.assigned || '');
    else if (h.project) chip('st-harken', more ? 'warn' : 'ok', h.project.name + ' · ' + where + (h.unsaved ? ' · 待保存' : '') +
      (more ? ' · 本机开着 ' + (more + 1) + ' 个 Studio' : ''),
      '当前工程：' + h.project.path + '\n' + modeText(h) + (more ? '\n本机还开着：\n' + others().join('\n') : ''));
    else if (h.assigned) chip('st-harken', 'warn', fileName(h.assigned) + ' · 未同步', h.assigned + '\n' + (h.syncError || '点这里展开，再点「同步」读取这个工程。'));
    else chip('st-harken', 'warn', '未指派 · 点此设置', '点这里选择要写入的 Harken 工程。');
    if (!h.saveError) $('st-harken').title += (projectOpen ? '\n再点一次收起工程设置。' : '\n点这里展开工程设置。');
  }
  function renderNotice() {
    if (notice && Date.now() > notice.until) notice = null;
    const node = $('notice');
    node.hidden = !notice;
    if (notice) { node.textContent = notice.message; node.className = notice.bad ? 'bad' : ''; }
  }
  function renderPreview() {
    let title = '正在读取…', detail = '';
    const n = state?.nuendo, m = state?.mixdown || {};
    if (!state || state.standby) { title = '正在连接接收程序…'; }
    else if (!n?.connected) { title = n?.error === 'noActiveProject' ? 'Nuendo 里没有打开的工程' : '没有连接到 Nuendo'; detail = '打开 Nuendo 工程后，这里显示循环标记和本次导出的预览。'; }
    else if (m.writable) {
      const count = {create:0, update:0, none:0, nameTaken:0, orphanBinding:0, reading:0, unresolved:0, offline:0, blocked:0};
      const rows = markers().filter(isChecked);
      for (const row of rows) count[row.plan]++;
      if (!rows.length) { title = '缩混窗口里没有勾选标记'; detail = '在左侧「导出」一列或 Nuendo 缩混窗口里勾选要导出的标记。'; }
      else {
        title = '本次导出 ' + rows.length + ' 条：更新 ' + count.update + ' · 新建 ' + count.create +
          (count.none ? ' · 跳过 ' + count.none + '（未编排）' : '') +
          (count.reading ? ' · 正在读取目录 ' + count.reading : '') +
          (count.offline ? ' · 等待 Harken ' + count.offline : '') +
          (count.orphanBinding ? ' · 导出后确认改绑 ' + count.orphanBinding : '') +
          (count.unresolved + count.blocked + count.nameTaken ? ' · 需处理 ' + (count.unresolved + count.blocked + count.nameTaken) : '');
        detail = '在 Nuendo「导出音频缩混」点「导出音频」即可。' + (count.none ? '未编排的条目会被跳过，不写入 Harken。' : '');
      }
    } else {
      const arranged = markers().filter(row => row.plan !== 'none').length;
      title = m.error ? '勾选同步暂不可用' : m.open ? '标记轨待确认' : '缩混窗口未打开';
      detail = (m.error ? syncUnavailable : m.open ? errors.ambiguousMarkerTrack :
        '编排现在就可以做。打开 Nuendo「导出音频缩混」后，这里会显示本次导出的预览。') +
        ' 已编排 ' + arranged + ' 条，导出时按文件对应的标记写入。';
    }
    const closed = markers().filter(row => row.plan === 'offline');
    if (closed.length) {
      const names = [...new Set(closed.map(row => row.arrangement.projectName))].join('、');
      detail += ' ' + closed.length + ' 条的目标工程「' + names + '」尚未同步目录，点顶部「Harken 工程」同步后可预览，导出时也会自动连接写入。';
    }
    renderPair();
    if ($('preview-title').textContent !== title) $('preview-title').textContent = title;
    if ($('preview-detail').textContent !== detail) $('preview-detail').textContent = detail;
  }
  // Long sound names wrap after an underscore or slash rather than inside a word; <wbr> adds no text when copied.
  const breakable = text => String(text).split(/(?<=[_/])/).flatMap((part, i) => i ? [document.createElement('wbr'), part] : [part]);
  // Paths are shown in full and wrap inside their column; the tooltip repeats them with the project name.
  const segments = path => String(path || '').split('/').filter(Boolean);
  const parentOf = path => segments(path).slice(0, -1).join('/');
  function planCell(row) {
    const cell = el('div', 'plan'), a = row.arrangement, b = row.binding;
    const target = a ? a.parentPath + (a.kind === 'random' ? ' › 随机「' + a.groupName + '」' : '') : '';
    const sound = b ? (b.soundName && b.soundName !== row.name ? '「' + b.soundName + '」 ' : '') + parentOf(b.soundPath) +
      (b.deliveredAt ? ' · ' + clock(b.deliveredAt) + ' 交付' : '') + (b.takeover ? ' · 接管已有的同名 Sound' : '') : '';
    const tip = [a && 'Harken 位置：' + [a.projectName, a.parentPath, a.kind === 'random' ? '随机容器「' + a.groupName + '」' : ''].filter(Boolean).join(' / '),
      b && 'Sound：' + b.soundPath, b?.deliveredAt && '上次交付：' + clock(b.deliveredAt),
      a && (a.action ? '播放事件：' + (row.actionName || '名称里没有英文字母或数字，不生成') : '不生成播放事件'),
      a && a.action && (a.packPlatforms.length ? '打包：' + a.packPlatforms.map(platformName).join('、') : '不打包')];
    const add = (cls, label, textValue, note) => {
      cell.append(el('span', 'badge ' + cls, label), document.createTextNode(textValue));
      cell.title = [note, ...tip].filter(Boolean).join('\n');
    };
    if (row.plan === 'none') add('', isChecked(row) && writable() ? '跳过' : '未编排', isChecked(row) && writable() ? '不写入 Harken' : '');
    else if (row.plan === 'create') add('create', '新建', target);
    else if (row.plan === 'update') add('update', '更新', sound, b?.takeover ? 'Harken 里已有同名 Sound「' + b.soundName + '」，导出时换成这次的文件，之后作为这条标记的 Sound 更新。' : '');
    else if (row.plan === 'orphanBinding') {
      const original = row.originalMarker;
      const label = ['原绑定标记', original?.trackTitle, original && '#' + original.id, '已不存在'].filter(Boolean).join(' ');
      add('blocked', label, '导出后可确认绑定到当前标记 #' + row.id);
    }
    else if (row.plan === 'nameTaken') add('blocked', '名称已占用', '同名 Sound 已绑定其他标记');
    else if (row.plan === 'reading') add('', '正在读取目录', target);
    else if (row.plan === 'unresolved') add('unresolved', '目标待确认', '请重新选择', '原目标位置在 Harken 工程里找不到了，请重新选择。');
    else if (row.plan === 'offline') add('offline', '待同步', a.projectName, '还没有读取「' + a.projectName + '」的目录；点顶部「Harken 工程」同步后可核对位置，导出时也会自动连接写入。');
    else if (row.plan === 'blocked') add('blocked', '位置冲突', '请核对原 Sound', '上次交付到「' + b.soundPath + '」。如果已删除原 Sound，重试时会核对并按当前编排写入。');
    return cell;
  }
  function visibleMarkers() {
    const query = filter.trim().toLowerCase();
    return markers().filter(row => !query || ('#' + row.id + ' ' + (row.name || '')).toLowerCase().includes(query));
  }
  function renderMarkers() {
    const rows = visibleMarkers();
    const known = new Set(markers().map(row => row.id));
    for (const id of [...picked]) if (!known.has(id)) picked.delete(id);
    $('track').textContent = state?.track?.title || '循环标记';
    $('picked').textContent = picked.size ? '已选 ' + picked.size + ' 条' : '';
    $('arrange').disabled = !picked.size || busy;
    $('clear').disabled = busy || !markers().some(row => picked.has(row.id) && row.arrangement);
    $('pick-checked').hidden = !writable();
    $('empty').hidden = rows.length > 0;
    $('empty').textContent = !state?.nuendo?.connected ? '' : markers().length ? '没有符合筛选条件的标记。' : '当前标记轨没有循环标记。';
    once('markers', [rows, [...picked], desired && [...desired], writable(), busy], () => {
      const list = document.createDocumentFragment();
      for (const row of rows) {
        const line = el('div', 'marker' + (picked.has(row.id) ? ' picked' : '') + (writable() && !isChecked(row) ? ' off' : ''));
        line.dataset.id = row.id; line.setAttribute('role', 'option'); line.setAttribute('aria-selected', picked.has(row.id));
        const box = el('label', 'box'), input = el('input');
        input.type = 'checkbox'; input.checked = isChecked(row); input.disabled = !writable();
        input.title = writable() ? '在缩混窗口勾选或取消这条标记' : state?.mixdown?.open ? '先在上方选出缩混窗口显示的标记轨' : '打开缩混窗口后可在这里勾选';
        box.append(input);
        const name = el('div', 'name'); name.append(el('small', '', '#' + row.id), ...breakable(row.name || '未命名'));
        line.append(box, name, planCell(row));
        list.append(line);
      }
      $('markers').replaceChildren(list);
    });
  }
  const stateLabels = {received:['', '排队中'], writing:['', '写入中'], superseded:['', '较旧的版本，没有覆盖 Harken 里的新版'],
    dismissed:['', '已放弃'], skipped:['warn', '未编排，已跳过'], waiting:['warn', '等待自动重试']};
  const doneLabels = {created:'已新建', updated:'已更新', unchanged:'素材已是本次版本'};
  function itemNode(item, withActions) {
    const li = el('li');
    const title = item.markerId != null ? '#' + item.markerId + ' ' + (item.markerName || '') : item.file;
    const nameNode = el('span', 'item-name'); nameNode.append(...breakable(title));
    li.append(nameNode);
    let level = '', label = '';
    if (item.state === 'done') { level = 'ok'; label = (doneLabels[item.status] || '已完成') + (item.soundPath ? ' · ' + parentOf(item.soundPath) : ''); }
    else if (item.state === 'confirm') { level = 'warn'; label = '需要确认：' + item.error; }
    else if (item.state === 'failed') { level = 'bad'; label = '没有写入：' + item.error; }
    else if (item.state === 'waiting' && item.code === 'sourceProjectClosed') { level = ''; label = item.error; }
    else if (item.state === 'waiting' && item.code === 'nuendoBusy') { level = ''; label = 'Nuendo 还在导出，稍后自动写入'; }
    else if (item.state === 'waiting' && item.error) { level = 'warn'; label = '等待重试：' + item.error; }
    else [level, label] = stateLabels[item.state] || ['', item.state];
    li.append(el('span', 'item-state ' + level, label));
    const extra = [];
    if (item.state === 'done' && item.action) {
      const ev = item.action;
      if (ev.status === 'created') extra.push(['ok', '事件 ' + ev.name + ' 已新建']);
      else if (ev.status === 'kept') extra.push(['ok', '事件 ' + ev.name]);
      else extra.push(['warn', '没有生成事件：' + (ev.message || '')]);
    }
    if (item.state === 'done' && item.pack) {
      const pk = item.pack;
      if (pk.state === 'pending') extra.push(['', '等待 Harken 工程保存后打包']);
      else if (pk.state === 'built') extra.push(['ok', '已打包 ' + pk.files.map(f => f.platform).join('、')]);
      else {
        const built = (pk.files || []).filter(f => f.ok).map(f => f.platform);
        if (built.length) extra.push(['ok', '已打包 ' + built.join('、')]);
        extra.push(['bad', '打包失败：' + (pk.message || '')]);
      }
    }
    for (const [cls, text] of extra) li.append(el('span', 'item-extra ' + cls, text));
    li.title = [title, label, item.soundPath && 'Sound：' + item.soundPath, ...extra.map(e => e[1]),
      ...(item.pack?.files || []).map(f => f.platform + '：' + f.file)].filter(Boolean).join('\n');
    const buttons = [];
    const button = (text, run) => { const b = el('button', '', text); b.disabled = busy; b.onclick = run; buttons.push(b); };
    const send = action => () => act('/delivery', {id:item.id, action});
    const sameItemContext = () => !!(state?.nuendo?.connected && item.onCurrentTrack
      && item.projectPath && state.nuendo.projectPath?.toLowerCase() === item.projectPath.toLowerCase()
      && (!item.trackKey || item.trackKey === state.track?.key || (item.trackAdr != null && item.trackAdr === state.track?.adr)));
    const retarget = () => {
      if (item.markerId == null) return;
      if (!sameItemContext()) return say('这条记录属于其他工程或标记轨，请先切回原工程。', true);
      picked = new Set([item.markerId]); openEditor(item.id);
    };
    const only = () => {
      if (!sameItemContext()) return say('这条记录属于其他工程或标记轨，请先切回原工程。', true);
      const text = '#' + item.markerId + (item.markerName ? '「' + item.markerName + '」' : '');
      if (!writable()) return say('请在 Nuendo「导出音频缩混」窗口只勾选 ' + text + '，然后点「导出音频」。');
      setChecks(new Set([item.markerId]), '已在缩混窗口只勾选 ' + text + '，请在 Nuendo 点「导出音频」。');
    };
    if (item.state === 'done' && item.pack?.state === 'failed') button('重新打包', send('repack'));
    if (withActions) {
      if (item.state === 'confirm') {
        if (item.code === 'orphanBinding') button('确认改绑并写入', () => act('/delivery', {id:item.id, action:'confirm', proposal:item.proposal}));
        else if (item.code === 'soundMissing') button('重新新建这条 Sound', send('recreate')); else button('确认并更新', send('confirm'));
        button('放弃这份文件', send('dismiss'));
      } else if (item.state === 'waiting') { button('立即重试', send('retry')); button('放弃这份文件', send('dismiss')); }
      else if (item.state === 'skipped' && item.markerId != null && sameItemContext()) button('编排这条标记并写入', retarget);
      else if (item.state === 'failed') {
        if (['targetMissing', 'targetReassigned', 'nameTaken', 'invalidArrangement'].includes(item.code) && sameItemContext()) button('重新选择目标', retarget);
        button(item.code === 'error' ? '核对 Harken 结果并重试' : '重试', send('retry'));
        if (item.markerId != null && sameItemContext()) button('只重导这一条', only);
        button('放弃这份文件', send('dismiss'));
      }
    }
    if (buttons.length) { const box = el('div', 'item-actions'); box.append(...buttons); li.append(box); }
    return li;
  }
  function renderRounds() {
    const rounds = state?.rounds || [], current = rounds[0];
    $('round').hidden = !current;
    $('no-results').hidden = !!current;
    $('history').hidden = rounds.length < 2;
    const open = current ? current.items.filter(item => ['failed', 'confirm', 'waiting'].includes(item.state)).length : 0;
    const note = !current ? '' : current.active ? '（进行中）' : open ? '（' + open + ' 条待处理）' : '';
    if ($('tab-results-note').textContent !== note) $('tab-results-note').textContent = note;
    if (!current) return;
    once('round', [current, state?.nuendo?.projectPath, state?.track?.key, busy, writable()], () => {
      const total = Math.max(current.expected || 0, current.items.length);
      $('round-title').textContent = (current.active ? '本轮导出（进行中）' : '最近一次导出') + ' · ' + clock(current.started) +
        (current.recovered ? ' · 接收程序离线期间的导出' : '');
      $('round-progress').textContent = '已处理 ' + current.settled + ' / ' + total +
        (current.expected && current.items.length < current.expected && current.active ? '（已收到 ' + current.items.length + '）' : '');
      $('round-bar').firstElementChild.style.width = (total ? Math.round(current.settled * 100 / total) : 0) + '%';
      $('round-items').replaceChildren(...current.items.map(item => itemNode(item, true)));
      const written = current.items.some(item => item.state === 'done' && (item.status !== 'unchanged' || item.action?.status === 'created'));
      $('round-foot').textContent = !written ? '' : current.saved ? 'Harken 工程已保存。' : '写入完成后会自动保存 Harken 工程。';
    });
    once('history', [rounds.slice(1), state?.nuendo?.projectPath, state?.track?.key, busy], () => {
      $('history').firstElementChild.textContent = '更早的导出（' + (rounds.length - 1) + ' 轮）';
      $('history-items').replaceChildren(...rounds.slice(1).map(round => {
        const box = el('div', 'history-round');
        const done = round.items.filter(item => item.state === 'done').length;
        box.append(el('b', '', clock(round.started) + ' · ' + round.items.length + ' 条，已写入或确认 ' + done + ' 条'));
        const list = el('ul'); list.append(...round.items.map(item => itemNode(item, ['failed', 'confirm', 'waiting'].includes(item.state))));
        box.append(list);
        return box;
      }));
    });
  }
  // Marker numbers restart on every track, so the mixdown window's checks can fit several tracks. The user names the
  // one the window shows once per project file; a pairing told apart by memory can be corrected the same way.
  function renderPair() {
    const m = state?.mixdown || {}, choices = m.open && !m.writable && !m.error ? m.choices || [] : [];
    const paired = m.writable ? m.paired : null;
    $('pair').hidden = !choices.length && !paired;
    once('pair', [choices, paired, m.trackStorageId, busy], () => {
      const projectPath = state?.nuendo?.projectPath, trackStorageId = m.trackStorageId;
      if (choices.length) {
        const buttons = choices.map((choice, index) => {
          const go = el('button', index ? '' : 'primary', choice.title + '（' + choice.count + ' 个标记）');
          go.disabled = busy;
          go.onclick = () => act('/mixdown/track', {projectPath, trackStorageId, adr:choice.adr},
            () => say('已记住：缩混窗口显示的是「' + choice.title + '」。'));
          return go;
        });
        $('pair').replaceChildren(el('span', '', '缩混窗口显示的是：'), ...buttons);
      } else if (paired) {
        const change = el('button', 'link', '不对，重新选');
        change.disabled = busy;
        change.onclick = () => act('/mixdown/track', {projectPath, trackStorageId, adr:null});
        $('pair').replaceChildren(el('span', '', '缩混窗口对应标记轨「' + paired.title + '」'), change);
      } else $('pair').replaceChildren();
    });
  }
  function renderProjectData() {
    const info = state?.projectData || null;
    $('choose').hidden = !info?.choice;
    if (info?.choice) once('choose', [info.project, info.candidates, busy], () => {
      const projectPath = state.nuendo.projectPath;
      const list = el('ul', 'offers');
      for (const offer of info.candidates) {
        const row = el('li');
        const go = el('button', offer.matched === offer.total ? 'primary' : '', '沿用这一份');
        go.disabled = busy;
        go.onclick = () => act('/project-data/inherit', {projectPath, source:offer.path},
          () => say('已沿用「' + offer.name + '」的编排。之后「' + info.project + '」单独保存，不影响「' + offer.name + '」。'));
        row.append(el('b', '', offer.name), el('span', '', '编排 ' + offer.total + ' 条，与当前标记对得上 ' + offer.matched + ' 条'), go);
        list.append(row);
      }
      const blank = el('button', '', '从空白开始');
      blank.disabled = busy;
      blank.onclick = () => act('/project-data/blank', {projectPath}, () => say('「' + info.project + '」从空白开始编排。'));
      const foot = el('div', 'choose-foot');
      foot.append(blank, el('span', '', '选好之前，这个 npr 导出的文件不会写入 Harken。'));
      $('choose').replaceChildren(
        el('p', '', '「' + info.project + '」还没有自己的编排数据。同一文件夹里这些 npr 有编排，选一份复制过来，之后两边各自保存：'),
        list, foot);
    });
    let text = '', bad = false, tip = info?.file || '';
    if (info?.problem) { text = info.problem; bad = true; }
    else if (info?.own && info.file) {
      const origin = info.origin || {};
      text = '编排数据：' + info.file.split(/[\\/]/).slice(-2).join('\\');
      if (origin.kind === 'inherited') text += ' · 沿用自 ' + origin.source;
      if (origin.kind === 'inherited') tip += '\n' + clock(origin.at) + ' 沿用自 ' + origin.source;
      else if (origin.kind === 'migrated') tip += '\n' + clock(origin.at) + ' 从本机旧记录搬入';
    }
    once('datafile', [text, bad, tip], () => {
      const line = $('datafile');
      line.hidden = !text; line.textContent = text; line.classList.toggle('bad', bad);
      line.title = tip;
    });
  }

  // -- editor ------------------------------------------------------------------
  function openEditor(retry) {
    if (!picked.size || !state?.nuendo?.connected || !state?.track?.key) return;
    const ids = markers().filter(row => picked.has(row.id)).map(row => row.id);
    if (!ids.length) return;
    const rows = markers().filter(row => picked.has(row.id) && row.arrangement);
    const first = rows[0]?.arrangement;
    const shared = first && rows.length === ids.length && rows.every(row => JSON.stringify(row.arrangement) === JSON.stringify(first));
    editing = shared ? {target:first.parentId, kind:first.kind, group:first.groupName, action:first.action,
      platforms:first.packPlatforms} : {...remembered};
    editing.defaultPlatforms = editing.platforms == null && !harken();
    if (editing.platforms == null) editing.platforms = platforms().map(p => p.id);
    editing.projectPath = state.nuendo.projectPath;
    editing.trackKey = state.track.key;
    editing.markerIds = ids;
    editing.retry = retry || null;
    editing.revealAfterSync = !!editing.target;
    editing.requesting = Boolean(state.harken?.assigned);
    if (editing.requesting) syncEditor(editing);
    revealTarget();
    treeQuery = ''; $('tree-search').value = '';
    painted.tree = painted.editor = null;
    render();
  }
  async function syncEditor(draft) {
    try {
      await api('/harken/refresh', {});
    } catch (error) {
      if (draft === editing) say(describe(error.message), true);
    } finally {
      draft.requesting = false;
      await load();
    }
  }
  function closeEditor() { editing = null; render(); }
  function revealTarget() {
    const byId = new Map(containers().map(c => [c.id, c]));
    for (let node = byId.get(editing?.target); node && node.parent; node = byId.get(node.parent)) expanded.add(node.parent);
  }
  function renderTree() {
    const all = containers();
    const emptyText = !state.harken?.assigned ? '先点顶部「Harken 工程」指派工程' :
      state.harken.syncError || '正在读取目标位置…';
    once('tree', [all, [...expanded], treeQuery, editing.target, emptyText], () => {
      const children = new Map();
      for (const c of all) if (c.parent != null) (children.get(c.parent) || children.set(c.parent, []).get(c.parent)).push(c);
      const list = document.createDocumentFragment();
      const add = (c, depth, full) => {
        const kids = children.get(c.id) || [];
        const node = el('div', 'node' + (c.id === editing.target ? ' on' : ''));
        node.dataset.id = c.id; node.style.paddingLeft = (6 + depth * 14) + 'px';
        node.setAttribute('role', 'treeitem'); node.setAttribute('aria-selected', c.id === editing.target);
        const twist = el('span', 'twist', !full && kids.length ? (expanded.has(c.id) ? '▾' : '▸') : '');
        node.append(twist, document.createTextNode(full ? c.path : c.name));
        list.append(node);
        if (!full && expanded.has(c.id)) for (const kid of kids) add(kid, depth + 1, false);
      };
      const query = treeQuery.trim().toLowerCase();
      if (query) {
        const hits = all.filter(c => c.path.toLowerCase().includes(query)).slice(0, 200);
        for (const hit of hits) add(hit, 0, true);
        if (!hits.length) list.append(el('div', 'node', '没有匹配的位置'));
      } else {
        const root = all.find(c => c.id === ROOT);
        if (root) add(root, 0, false); else list.append(el('div', 'node', emptyText));
      }
      $('tree').replaceChildren(list);
    });
  }
  function validEditor() {
    if (!editing || !harken() || !state?.nuendo?.connected || !editing.markerIds?.length) return false;
    if (state.nuendo.projectPath?.toLowerCase() !== editing.projectPath.toLowerCase() || state.track?.key !== editing.trackKey) return false;
    if (!editing.markerIds.every(id => markers().some(m => m.id === id))) return false;
    if (!containers().some(c => c.id === editing.target)) return false;
    return editing.kind === 'sound' || (!!editing.group.trim() && !/[\/\\:*?"<>|]/.test(editing.group));
  }
  function renderEditor() {
    $('editor').hidden = !editing;
    document.body.classList.toggle('editing', !!editing);
    if (!editing) return;
    if (!editing.markerIds?.length) return closeEditor();
    const ids = editing.markerIds.map(id => '#' + id);
    $('editing').textContent = '编排 ' + ids.length + ' 条标记：' + (ids.length > 8 ? ids.slice(0, 8).join('、') + ' 等' : ids.join('、'));
    const h = state?.harken || {};
    if (editing.defaultPlatforms && harken() && platforms().length) {
      editing.platforms = platforms().map(p => p.id);
      editing.defaultPlatforms = false;
    }
    if (editing.revealAfterSync && containers().some(c => c.id === editing.target)) {
      revealTarget();
      editing.revealAfterSync = false;
    }
    renderTree();
    const chosen = containers().find(c => c.id === editing.target);
    $('chosen').textContent = chosen ? '已选：' + chosen.path : '请选择目标位置';
    for (const radio of document.querySelectorAll('input[name=kind]')) radio.checked = radio.value === editing.kind;
    $('group').hidden = editing.kind !== 'random';
    if (document.activeElement !== $('group') && $('group').value !== editing.group) $('group').value = editing.group;
    once('recent', [state?.recents, harken()?.path, containers().length], () => {
      const mine = (state?.recents || []).filter(r => harken() && r.projectPath && r.projectPath.toLowerCase() === harken().path.toLowerCase()
        && containers().some(c => c.id === r.parentGuid)).slice(0, 4);
      $('recent').hidden = !mine.length;
      $('recent').replaceChildren(el('span', '', '最近使用：'), ...mine.map((r, index) => {
        const where = containers().find(c => c.id === r.parentGuid).path;
        const b = el('button', '', (index ? '' : '上一条：') + where.split('/').slice(-2).join('/') + (r.kind === 'random' ? ' · 随机「' + r.groupName + '」' : ''));
        b.title = where;
        b.onclick = () => { editing.target = r.parentGuid; editing.kind = r.kind; editing.group = r.groupName || '';
          if (r.action != null) { editing.action = r.action; editing.platforms = r.packPlatforms || []; }
          revealTarget(); render(); };
        return b;
      }));
    });
    $('make-event').checked = !!editing.action;
    const rows = markers().filter(row => editing.markerIds.includes(row.id));
    const names = editing.kind === 'random' ? [eventName(editing.group)] : rows.map(row => eventName(row.name));
    const unusable = names.filter(n => !n).length;
    $('event-name').className = 'hint' + (editing.action && unusable ? ' warn' : '');
    $('event-name').textContent = !editing.action ? '不生成事件，也不打包。' :
      editing.kind === 'random' ? (names[0] ? '生成一个事件 ' + names[0] + '，播放这个随机容器。' : '容器名里没有英文字母或数字，不能生成事件。') :
      (names.length === 1 ? (names[0] ? '生成事件 ' + names[0] + '。' : '') : '每条标记生成一个事件，例如 ' + (names.find(Boolean) || '') + '。') +
      (unusable ? ' ' + unusable + ' 条标记名里没有英文字母或数字，不生成事件。' : '') + ' 已有同名事件且播放的就是这个 Sound 时直接沿用。';
    once('platforms', [platforms(), editing.platforms, editing.action], () => {
      $('pack-platforms').replaceChildren(...platforms().map(p => {
        const label = el('label', 'check'), box = el('input');
        box.type = 'checkbox'; box.checked = editing.platforms.includes(p.id); box.disabled = !editing.action;
        box.onchange = () => { editing.platforms = box.checked ? [...editing.platforms, p.id] : editing.platforms.filter(id => id !== p.id); render(); };
        label.append(box, document.createTextNode(p.name));
        return label;
      }));
    });
    $('pack-hint').textContent = !harken() ? '' : !editing.action ? '打包需要先生成播放事件。' :
      !editing.platforms.length ? '不打包。' : '每轮导出写入并保存后，按所选平台打出全工程事件包并核对本条包文件（同批同工程共用一次打包）。';
    $('editor-status').textContent = !harken() ? (h.assigned ? (h.syncError || '正在读取目标位置…') : '先点顶部「Harken 工程」指派工程。') :
      editing.kind === 'random' && /[\/\\:*?"<>|]/.test(editing.group) ? '随机容器名称不能包含 / \\ : * ? " < > |' : '';
    $('save').disabled = busy || editing.requesting || !!h.syncing || !validEditor();
  }
  // The receiver is switched off from here. Switching it back on is the panel's job: this page goes away with it.
  function renderReceiver() {
    const entry = $('st-receiver');
    $('receiver').hidden = !receiverOpen;
    if (!embedded) return;
    entry.setAttribute('aria-expanded', receiverOpen);
    entry.title += (entry.title ? '\n' : '') + (receiverOpen ? '再点一次收起。' : '点这里可以关闭接收程序。');
    if (!receiverOpen) return;
    const waiting = Date.now() - stopAsked < 8000;
    $('receiver-state').textContent = waiting ? '正在关闭…' :
      entry.lastElementChild.textContent + (state?.receiver?.version ? ' · 版本 ' + state.receiver.version : '');
    $('receiver-stop').disabled = waiting;
    $('receiver-hint').textContent = '关闭后，Nuendo 导出的文件不会写入 Harken，「Unity 技能播放同步」也读不到工程数据；已经收到的文件会先处理完。' +
      '关闭的状态在重启 Nuendo 后仍然保持，之后在这个位置可以重新开启。';
  }
  // The Harken project belongs to the whole page (one per Nuendo project file), not to one arrangement.
  function renderProject() {
    const h = state?.harken || {}, connected = !!state?.nuendo?.connected;
    $('project').hidden = !projectOpen;
    $('st-harken').setAttribute('aria-expanded', projectOpen);
    if (!projectOpen) return;
    $('target').textContent = harken() ? harken().name : h.assigned ? fileName(h.assigned) : '还没有指派';
    $('target-path').textContent = harken() ? harken().path : h.assigned || '';
    $('target-cli').hidden = !h.cliPath;
    $('target-cli').textContent = h.cliPath ? (h.project?.mode === 'studio' ? 'Studio CLI' : '后台交付 CLI') + ' · ' + h.cliPath : '';
    $('target-mode').className = 'hint' + (!harken() && (h.syncError || h.assigned) ? ' warn' : '');
    $('target-mode').textContent = h.syncError ? '没有读到：' + h.syncError : h.syncing ? '正在读取这个工程…' : harken() ? modeText(h) :
      h.assigned ? (h.syncError ? '没有读到：' + h.syncError : '点「同步」读取这个工程的位置和平台。') :
      connected ? '选择这个 Nuendo 工程要写入的 Harken 工程。所有标记的编排都写入它。' : '打开 Nuendo 工程后选择要写入的 Harken 工程。';
    const showAssign = connected && (assigning || !h.assigned);
    $('assign').hidden = !showAssign;
    $('assign-toggle').textContent = showAssign && h.assigned ? '收起' : '更换工程';
    $('assign-toggle').hidden = !h.assigned || !connected;
    $('project-sync').hidden = !h.assigned;
    $('project-sync').disabled = busy || !!h.syncing;
    const target = h.assigned || harken()?.path;
    const isDefault = sameProjectPath(target, h.defaultProject);
    $('project-default').hidden = !connected || !target;
    $('project-default').disabled = busy;
    $('project-default').textContent = isDefault ? '取消默认工程' : '设为默认工程';
    $('project-default').setAttribute('aria-pressed', String(isDefault));
    once('assign', [h.openProjects, h.recentProjects, h.assigned, showAssign], () => {
      const seen = new Set(), rows = [];
      for (const [list, tag] of [[h.openProjects || [], 'Studio 中打开：'], [h.recentProjects || [], '最近用过：']])
        for (const path of list) if (!seen.has(path.toLowerCase())) { seen.add(path.toLowerCase()); rows.push([tag, path]); }
      $('assign-choices').replaceChildren(...rows.filter(([, p]) => !h.assigned || p.toLowerCase() !== h.assigned.toLowerCase()).map(([tag, path]) => {
        const b = el('button', '', tag + path);
        b.onclick = () => assign(path);
        return b;
      }));
    });
    $('target-others').hidden = !harken() || harken().mode !== 'studio' || !others().length;
    $('target-others').textContent = '本机还开着 ' + others().length + ' 个 Studio（' + others().join('；') + '），编排写入上面这个工程。';
  }
  function render() {
    const currentKey = state?.nuendo?.connected ? state.nuendo.projectPath.toLowerCase() + '\0' + (state.track?.key || '') : null;
    if (lastContextKey !== null && currentKey !== lastContextKey) {
      desired = checkContext = null;
      picked.clear(); anchor = checkAnchor = null;
      if (editing) { editing = null; say('工程或标记轨已改变，未保存的编排已取消。', true); }
    }
    if (currentKey !== null) lastContextKey = currentKey;
    renderStatus(); renderReceiver(); renderNotice(); renderProject(); renderPreview(); renderProjectData(); renderMarkers(); renderRounds(); renderEditor();
  }

  // -- events ------------------------------------------------------------------
  // Narrow windows show one pane at a time.
  const showPane = pane => {
    document.body.dataset.pane = pane;
    for (const tab of document.querySelectorAll('#tabs button')) {
      tab.classList.toggle('on', tab.dataset.pane === pane);
      tab.setAttribute('aria-selected', String(tab.dataset.pane === pane));
    }
  };
  for (const tab of document.querySelectorAll('#tabs button')) tab.onclick = () => showPane(tab.dataset.pane);
  showPane('list');

  // Shift+click on a checkbox sets every visible marker between it and the last clicked one to the same state.
  let checkAnchor = null, rangeClick = false;
  $('markers').addEventListener('click', event => {
    if (event.target.type === 'checkbox') rangeClick = event.shiftKey;
  }, true);
  $('markers').addEventListener('change', event => {
    const input = event.target, line = input.closest('.marker');
    if (!line || input.type !== 'checkbox') return;
    const next = new Set(desired || serverChecked()), id = Number(line.dataset.id);
    const order = visibleMarkers().map(row => row.id);
    let range = [id];
    if (picked.has(id) && picked.size > 1) {
      // As in Nuendo's mixdown list: the checkbox of a selected row applies to every selected row.
      range = order.filter(each => picked.has(each));
    } else if (rangeClick && checkAnchor != null && order.includes(checkAnchor)) {
      const [from, to] = [order.indexOf(checkAnchor), order.indexOf(id)].sort((a, b) => a - b);
      range = order.slice(from, to + 1);
    }
    for (const each of range) { if (input.checked) next.add(each); else next.delete(each); }
    checkAnchor = id; rangeClick = false;
    if (!setChecks(next)) { painted.markers = null; render(); }
  });
  $('markers').addEventListener('click', event => {
    const line = event.target.closest('.marker');
    if (!line || event.target.closest('.box')) return;
    const id = Number(line.dataset.id), order = visibleMarkers().map(row => row.id);
    if (event.shiftKey && anchor != null && order.includes(anchor)) {
      const [from, to] = [order.indexOf(anchor), order.indexOf(id)].sort((a, b) => a - b);
      if (!event.ctrlKey && !event.metaKey) picked.clear();
      for (const each of order.slice(from, to + 1)) picked.add(each);
    } else if (event.ctrlKey || event.metaKey) { if (picked.has(id)) picked.delete(id); else picked.add(id); anchor = id; }
    else { picked = new Set([id]); anchor = id; }
    render();
  });
  $('markers').addEventListener('dblclick', event => {
    const line = event.target.closest('.marker');
    if (line && !event.target.closest('.box')) { picked = new Set([Number(line.dataset.id)]); openEditor(); }
  });
  $('filter').oninput = () => { filter = $('filter').value; render(); };
  $('pick-checked').onclick = () => { picked = new Set(markers().filter(isChecked).map(row => row.id)); render(); };
  $('arrange').onclick = () => openEditor();
  $('clear').onclick = () => {
    const ids = markers().filter(row => picked.has(row.id) && row.arrangement).map(row => row.id);
    if (ids.length) act('/arrangement/clear', {...context(), markerIds:ids}, () => say('已清除 ' + ids.length + ' 条编排。已交付的 Sound 不受影响。'));
  };
  $('cancel').onclick = closeEditor;
  $('tree').addEventListener('click', event => {
    const node = event.target.closest('.node');
    if (!node || !node.dataset.id || !editing) return;
    if (event.target.classList.contains('twist') && event.target.textContent) {
      if (expanded.has(node.dataset.id)) expanded.delete(node.dataset.id); else expanded.add(node.dataset.id);
    } else { editing.target = node.dataset.id; expanded.add(node.dataset.id); }
    render();
  });
  $('tree-search').oninput = () => { treeQuery = $('tree-search').value; render(); };
  const toggleProject = () => { projectOpen = !projectOpen; assigning = false; if (projectOpen) receiverOpen = false; render(); };
  const toggleReceiver = () => { receiverOpen = !receiverOpen; if (receiverOpen) projectOpen = false; render(); };
  if (embedded) {
    const entry = $('st-receiver');
    entry.setAttribute('role', 'button'); entry.tabIndex = 0; entry.setAttribute('aria-controls', 'receiver');
    entry.onclick = toggleReceiver;
    entry.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleReceiver(); } };
  }
  $('receiver-stop').onclick = () => { stopAsked = Date.now(); parent.postMessage({type:'harken-tool-stop'}, '*'); render(); };
  $('st-harken').onclick = toggleProject;
  $('st-harken').onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleProject(); } };
  $('project-sync').onclick = () => act('/harken/refresh', {}, () => { projectOpen = false; say(''); });
  function sameProjectPath(a, b) {
    const key = path => path.replaceAll('\\', '/').toLowerCase();
    return !!a && !!b && key(a) === key(b);
  }
  $('project-default').onclick = () => {
    const h = state.harken, path = h.assigned || harken()?.path;
    const clear = sameProjectPath(path, h.defaultProject);
    act('/harken/default', {projectPath:state.nuendo.projectPath, harkenProjectPath:clear ? null : path,
      expectedDefault:h.defaultProject || null}, () => say(clear ? '已取消默认工程。' : '新开的 Nuendo 工程会沿用「' + fileName(path) + '」。'));
  };
  function assign(path) {
    if (!state?.nuendo?.connected) return say('没有连接到 Nuendo。', true);
    act('/harken/assign', {projectPath:state.nuendo.projectPath, harkenProjectPath:path}, () => {
      assigning = false; projectOpen = false; $('assign-path').value = '';
      say('已指派「' + fileName(path) + '」');
    });
  }
  $('assign-toggle').onclick = () => { assigning = !assigning; render(); if (assigning) $('assign-path').focus(); };
  $('assign-save').onclick = () => { const path = $('assign-path').value.trim().replace(/^"|"$/g, ''); if (path) assign(path); };
  $('assign-path').onkeydown = event => { if (event.key === 'Enter') $('assign-save').click(); };
  for (const radio of document.querySelectorAll('input[name=kind]')) radio.onchange = () => { if (editing) { editing.kind = radio.value; render(); if (radio.value === 'random') $('group').focus(); } };
  $('group').oninput = () => { if (editing) { editing.group = $('group').value; renderEditor(); } };
  $('make-event').onchange = () => { if (editing) { editing.action = $('make-event').checked; render(); } };
  $('save').onclick = () => {
    if (!validEditor()) return;
    const ids = [...editing.markerIds], retry = editing.retry;
    const body = {projectPath:editing.projectPath, trackKey:editing.trackKey, markerIds:ids,
      ...(retry ? {deliveryId:retry} : {}), harkenProjectPath:harken().path, parentId:editing.target,
      kind:editing.kind, groupName:editing.kind === 'random' ? editing.group.trim() : '', action:!!editing.action,
      packPlatforms:editing.action ? editing.platforms.filter(id => platforms().some(p => p.id === id)) : []};
    act('/arrangement', body, () => {
      remembered = {target:body.parentId, kind:body.kind, group:body.groupName, action:body.action, platforms:body.packPlatforms};
      editing = null;
      say('已保存 ' + ids.length + ' 条编排。');
      if (retry) api('/delivery', {id:retry, action:'retry'}).catch(e => say(describe(e.message), true));
    });
  };
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (editing) closeEditor(); else if (receiverOpen) toggleReceiver(); else if (projectOpen) toggleProject();
  });

  function toggle(on) {
    active = on;
    clearTimeout(timer);
    if (active && !document.hidden) load().then(schedule);
  }
  window.addEventListener('message', event => {
    if (event.source === parent && event.data?.type === 'harken-tool-visible') toggle(event.data.visible === true);
  });
  document.addEventListener('visibilitychange', () => toggle(active));
  if (window !== parent) parent.postMessage({type:'harken-tool-ready'}, '*');
  else toggle(true);
})();
