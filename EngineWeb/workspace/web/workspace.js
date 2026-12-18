'use strict';
const get = id => document.getElementById(id);
const bar = get('workspace-tabs'), tree = get('workspace-tree'), view = get('workspace-view');
const settings = get('tabp-settings'), catalog = get('mod-catalog'), stage = get('tabp-tools');
let nodes = [], tabId = null, toolId = null, generation = 0;
const expanded = new Set();
const updates = new BroadcastChannel('workspace-installed-mods');
const navigationKey = 'venus_workspace_navigation';
const catalogKey = 'venus_workspace_mod_catalog';
const collapsedCatalog = new Set();
let catalogBranches = new Map();
const search = get('tool-search');
const modFolder = get('web-mod-folder'), removeDialog = get('remove-web-mod-dialog');
let selectedRemoval = null;
let navigationStore, treeScroll = 0;
const navigationReady = restoreNavigation();

// Compare the two entry points without exposing a local filesystem path.
fetch('/workspace-identity', {cache:'no-store'})
  .then(response => response.ok ? response.text() : '')
  .then(identity => {
    if (/^[a-f0-9]{64}$/.test(identity))
      get('workspace-code').textContent = ' · 工作区编号 ' + identity.slice(0,8).toUpperCase();
  }).catch(() => { /* The label is optional if the service is restarting. */ });

async function restoreNavigation() {
  try {
    const hostSettings = window.venusPanelSettings;
    if (hostSettings) await hostSettings.ready;
    navigationStore = hostSettings || window.localStorage;
    const storedCatalog = JSON.parse(navigationStore.getItem(catalogKey));
    if (Array.isArray(storedCatalog)) {
      for (const id of storedCatalog) if (typeof id === 'string') collapsedCatalog.add(id);
    }
    const saved = JSON.parse(navigationStore.getItem(navigationKey));
    if (!saved || typeof saved !== 'object') return;
    tabId = saved.tabId;
    toolId = saved.toolId;
    if (Array.isArray(saved.expanded)) {
      for (const id of saved.expanded) if (typeof id === 'string') expanded.add(id);
    }
    if (typeof saved.search === 'string') search.value = saved.search;
    if (Number.isFinite(saved.scroll)) treeScroll = Math.max(0, saved.scroll);
    openLibrary(saved.libraryOpen === true);
  } catch { /* The workspace remains usable without saved preferences. */ }
}
function saveNavigation() {
  if (!navigationStore || !nodes.length) return;
  try {
    navigationStore.setItem(navigationKey, JSON.stringify({
      tabId, toolId, expanded:[...expanded], search:search.value, scroll:treeScroll,
      libraryOpen:stage.classList.contains('nav-open')
    }));
  } catch { /* Storage can be unavailable in a restricted browser. */ }
}

function button(text, action) {
  const item = document.createElement('button');
  item.type = 'button';
  item.textContent = text;
  item.addEventListener('click', action);
  return item;
}
function report(error) {
  const notice = get('workspace-error');
  notice.textContent = error.message;
  notice.hidden = false;
}
function icon(path, size = 24) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 ' + size + ' ' + size);
  svg.setAttribute('aria-hidden','true');
  const shape = document.createElementNS(svg.namespaceURI,'path');
  shape.setAttribute('d',path || 'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z M9 12h6 M12 9v6');
  svg.append(shape);
  return svg;
}
function span(className, text) {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}
function openLibrary(open) {
  stage.classList.toggle('nav-open',open);
  get('tool-switch').setAttribute('aria-expanded',String(open));
}
function syncAll() {
  const all = get('mod-all');
  const bundled = nodes.filter(node => !node.imported);
  const count = bundled.filter(node => node.installed).length;
  all.checked = bundled.length > 0 && count === bundled.length;
  all.indeterminate = count > 0 && count < bundled.length;
  all.disabled = !bundled.length;
  get('mod-count').textContent = '预装项已启用 ' + count + ' / ' + bundled.length;
}
function confirmDefaultCategory(parent) {
  const dialog = get('web-mod-category-dialog');
  get('web-mod-category-text').textContent =
    '当前工作区没有分类「' + parent + '」。只调整本机副本，原文件夹保持不变。';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close',
    () => resolve(dialog.returnValue === 'import'), {once:true}));
}
async function changeMods(route, data, success) {
  const controls = get('mod-controls');
  controls.disabled = true;
  try {
    const response = await fetch(route, {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(data)});
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      if (route === '/api/web-mods/import' && result?.missingCategory && !data.useDefaultCategory) {
        if (!await confirmDefaultCategory(result.missingCategory)) return;
        return await changeMods(route, {...data,useDefaultCategory:true},
          '已导入到「综合编辑」。请启用「工具」「综合编辑」和新工具。');
      }
      throw Error(result?.error || '修改 Mod 失败。');
    }
    updates.postMessage('changed');
    await refresh();
    const notice = get('mod-result');
    notice.textContent = success || '';
    notice.hidden = !success;
  } catch (error) { report(error); }
  finally { controls.disabled = false; syncAll(); }
}
async function encodeFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}
async function importFolder() {
  const files = Array.from(modFolder.files);
  modFolder.value = '';
  if (!files.length) return;
  try {
    if (files.length > 128 || files.reduce((total, file) => total + file.size, 0) > 4 * 1024 * 1024)
      throw Error('每个 Web Mod 最多 128 个文件，合计不超过 4 MiB。');
    const folder = files[0].webkitRelativePath.split('/')[0];
    const prefix = folder + '/';
    if (!folder || files.some(file => !file.webkitRelativePath.startsWith(prefix)))
      throw Error('请选择一个包含 mod.json 的文件夹。');
    const records = await Promise.all(files.map(async file => ({
      path:file.webkitRelativePath.slice(prefix.length), base64:await encodeFile(file),
    })));
    await changeMods('/api/web-mods/import', {files:records}, '已导入 Web Mod。启用后可在工具面板打开。');
  } catch (error) { report(error); }
}
function askRemove(node) {
  selectedRemoval = node.id;
  get('remove-web-mod-title').textContent = '移除「' + node.name + '」？';
  get('remove-web-mod-text').textContent = '它会从本机 Mod 列表移除。原来的文件夹不会被删除，之后仍可重新导入。';
  removeDialog.returnValue = '';
  removeDialog.showModal();
}
function catalogExpansion(id, open) {
  if (open) collapsedCatalog.delete(id); else collapsedCatalog.add(id);
  const branch = catalogBranches.get(id);
  if (!branch) return;
  branch.control.setAttribute('aria-expanded',String(open));
  branch.children.hidden = !open;
}
function saveCatalogExpansion() {
  try { navigationStore?.setItem(catalogKey,JSON.stringify([...collapsedCatalog])); }
  catch { /* Keep the current window usable when settings are unavailable. */ }
}
function expandAllCatalog(open) {
  for (const id of catalogBranches.keys()) catalogExpansion(id, open);
  saveCatalogExpansion();
}
function drawCatalog() {
  const byId = new Map(nodes.map(node => [node.id,node]));
  const children = new Map();
  const add = (parent,node) => {
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(node);
  };
  const groups = new Map();
  for (const node of nodes) {
    if (node.kind !== 'toolbar') {
      add(byId.has(node.parent) ? node.parent : null,node);
      continue;
    }
    const owner = node.catalogGroup && nodes.find(candidate =>
      (candidate.kind === 'group' || candidate.kind === 'tab' || candidate.kind === 'category') &&
      (candidate.id === node.catalogGroup || candidate.name === node.catalogGroup));
    const scope = owner?.id || node.catalogGroup || '';
    if (!groups.has(scope)) {
      let parent = owner?.id || null;
      if (!owner && node.catalogGroup) {
        parent = 'catalog:group:' + scope;
        add(null,{id:parent,name:node.catalogGroup,virtual:true});
      }
      const id = 'catalog:toolbar:' + scope;
      add(parent,{id,name:'顶栏',virtual:true});
      groups.set(scope,id);
    }
    add(groups.get(scope),node);
  }
  const compare = (a,b) => (a.virtual ? 0 : 1) - (b.virtual ? 0 : 1) ||
    (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name,'zh-CN');
  const focused = catalog.contains(document.activeElement) ? document.activeElement : null;
  const focusRow = focused?.closest('[data-id]')?.dataset.id;
  const focusAction = focused?.dataset.action;
  catalogBranches = new Map();
  function render(parent, trail = []) {
    return [...(children.get(parent) || [])].sort(compare).map(node => {
      const item = document.createElement('li'), row = document.createElement('div');
      const branch = children.has(node.id);
      const path = [...trail,node.name];
      item.className = 'ws-catalog-item';
      row.className = 'ws-mod ws-catalog-row';
      row.dataset.id = node.id;
      const label = document.createElement('div');
      label.className = 'ws-catalog-label';
      if (branch) {
        const toggle = button('', () => {
          catalogExpansion(node.id,collapsedCatalog.has(node.id));
          saveCatalogExpansion();
        });
        toggle.className = 'ws-disclosure';
        toggle.dataset.action = 'disclosure';
        toggle.setAttribute('aria-label','展开或收起 ' + path.join(' → '));
        toggle.append(icon('m6 3 5 5-5 5',16));
        label.append(toggle);
      } else label.append(span('ws-disclosure-pad',''));
      const names = document.createElement('span');
      names.className = 'ws-catalog-names';
      names.append(span('ws-catalog-name',node.name));
      if (node.installed && !node.mounted) {
        const hint = document.createElement('small');
        hint.textContent = '等待父项挂载';
        names.append(hint);
      }
      label.append(names);
      if (node.imported) label.append(span('ws-source',node.hostApi ? '已导入 · 申请 Nuendo 能力' : '已导入 · Web Mod'));
      row.append(label);
      if (!node.virtual) {
        const name = nodes.some(other => other !== node && other.name === node.name) ? path.join(' → ') : node.name;
        const actions = document.createElement('span');
        actions.className = 'ws-mod-actions';
        const toggle = button(node.installed ? '停用' : '启用', () =>
          changeMods('/api/mods',{id:node.id, installed:!node.installed}));
        toggle.dataset.action = 'enable';
        toggle.setAttribute('aria-label',toggle.textContent + ' ' + name);
        toggle.className = node.installed ? 'btn sec' : 'btn pri';
        actions.append(toggle);
        if (node.imported) {
          const remove = button('移除', () => askRemove(node));
          remove.dataset.action = 'remove';
          remove.className = 'btn sec';
          remove.setAttribute('aria-label','移除 ' + name);
          actions.append(remove);
        }
        row.append(actions);
      }
      item.append(row);
      if (branch) {
        const nested = document.createElement('ul');
        nested.className = 'ws-catalog';
        nested.id = 'mod-branch-' + catalogBranches.size;
        const control = label.querySelector('button');
        control.setAttribute('aria-controls',nested.id);
        catalogBranches.set(node.id,{control,children:nested});
        catalogExpansion(node.id,!collapsedCatalog.has(node.id));
        nested.append(...render(node.id,path));
        item.append(nested);
      }
      return item;
    });
  }
  catalog.replaceChildren(...render(null));
  if (focusRow && focusAction) {
    const row = [...catalog.querySelectorAll('[data-id]')].find(row => row.dataset.id === focusRow);
    row?.querySelector('[data-action="' + focusAction + '"]')?.focus({preventScroll:true});
  }
}
function draw() {
  const active = nodes.filter(node => node.mounted).sort((a,b) => (a.order ?? 100) - (b.order ?? 100));
  const children = parent => active.filter(node => node.parent === parent);
  const tabs = active.filter(node => node.kind === 'tab');
  const byId = new Map(nodes.map(node => [node.id,node]));
  function lineage(node) {
    const chain = [];
    while (node) { chain.unshift(node); node = byId.get(node.parent); }
    return chain;
  }
  if (!tabs.some(node => node.id === tabId)) tabId = tabs[0]?.id ?? null;
  const selectedTab = tabs.find(node => node.id === tabId);
  const selectedTool = active.find(node => node.kind === 'tool' && node.id === toolId);
  if (!selectedTool) toolId = null;

  bar.replaceChildren(...tabs.map(node => {
    const control = button(node.name, () => { tabId = node.id; setSettings(false); saveNavigation(); });
    if (node.symbol) {
      control.prepend(span('tab-symbol',node.symbol + ' '));
      control.setAttribute('aria-label',node.name);
    }
    control.dataset.id = node.id;
    control.className = 'tab-btn';
    control.classList.toggle('on',settings.hidden && node.id === tabId);
    control.setAttribute('aria-pressed', String(settings.hidden && node.id === tabId));
    return control;
  }));
  bar.hidden = !tabs.length;
  tree.replaceChildren();
  const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const tools = active.filter(node => node.kind === 'tool' && lineage(node)[0].id === tabId &&
    words.every(word => (lineage(node).map(item => item.name).join(' → ') + ' ' + (node.description || '')).toLowerCase().includes(word)));
  function renderGroup(category, container) {
    const matches = tools.filter(tool => lineage(tool).includes(category));
    if (words.length && !matches.length) return;
    const group = document.createElement('section');
    group.className = 'tw-group';
    group.dataset.id = category.id;
    const open = expanded.has(category.id) || Boolean(words.length);
    const control = button('', () => {
      if (open) expanded.delete(category.id); else expanded.add(category.id);
      draw();
      saveNavigation();
    });
    control.className = 'tw-group-hd';
    control.setAttribute('aria-label',category.name);
    control.append(icon('m6 3 5 5-5 5',16),span('',category.name),span('tw-group-count',String(matches.length)));
    control.setAttribute('aria-expanded', String(open));
    group.append(control);
    container.append(group);
    if (!open) return;
    for (const child of children(category.id)) {
      if (child.kind !== 'tool') renderGroup(child, group);
    }
    for (const tool of matches.filter(node => node.parent === category.id)) {
      const leaf = button('', () => { toolId = tool.id; openLibrary(false); draw(); saveNavigation(); });
      leaf.dataset.id = tool.id;
      leaf.className = 'tw-item';
      leaf.classList.toggle('sel',tool.id === toolId);
      leaf.setAttribute('aria-label',tool.name);
      const glyph = span('tw-item-ic',''), label = span('tw-item-tx','');
      glyph.append(icon(tool.iconPath));
      label.append(span('tw-item-name',tool.name),span('tw-item-desc',tool.description || ''));
      leaf.append(glyph,label);
      leaf.setAttribute('aria-pressed', String(tool.id === toolId));
      group.append(leaf);
    }
  }
  const categories = selectedTab ? children(tabId) : [];
  for (const category of categories) renderGroup(category, tree);
  if (words.length && !tree.childElementCount) tree.append(span('tw-nav-empty','没有匹配的工具'));
  const hasCategories = categories.length > 0;
  get('tool-switch').hidden = get('tool-nav').hidden = !hasCategories;
  tree.scrollTop = treeScroll;
  let current = selectedTab?.page ? selectedTab : null;
  if (selectedTool && lineage(selectedTool)[0] === selectedTab) current = selectedTool;
  if (settings.hidden && current?.hostFrame === 'engine' && current.page !== 'studio-web') {
    const refreshTool = button('↻ 刷新工作台', () => {
      const frame = Array.from(view.children).find(item => item.dataset.id === current.id);
      frame?.contentWindow.postMessage({type:'workspace-refresh'}, location.origin);
    });
    refreshTool.className = 'tab-wb-refresh';
    refreshTool.title = '重新加载当前工具';
    bar.append(refreshTool);
  }
  get('switch-name').textContent = current?.name || '选择工具';
  get('switch-icon').replaceChildren(icon(current?.iconPath));
  for (const frame of Array.from(view.children)) {
    const mounted = byId.get(frame.dataset.id);
    if (!mounted?.mounted || frame.dataset.mountVersion !== String(mounted.mountVersion)) frame.remove();
    else {
      const hide = !settings.hidden || frame.dataset.id !== current?.id;
      if (hide !== frame.hidden) {
        frame.hidden = hide;
        frame.contentWindow.postMessage({type:hide ? 'workspace-hidden' : 'workspace-visible'},location.origin);
      }
    }
  }
  if (settings.hidden && current && !Array.from(view.children).some(frame => frame.dataset.id === current.id)) {
    const frame = document.createElement('iframe');
    frame.dataset.id = current.id;
    frame.dataset.mountVersion = String(current.mountVersion);
    if (current.imported) frame.setAttribute('sandbox', 'allow-scripts');
    else if (window.venusPanelBridge) {
      frame.dataset.hostFrame = current.hostFrame || '';
      if (!current.hostFrame) frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads');
    }
    frame.title = current.name;
    frame.src = current.imported ? '/web-mods/' + current.id + '/' + current.page.split('/').map(encodeURIComponent).join('/') :
      '/mod/' + encodeURIComponent(current.id);
    if (current.imported && current.hostApi) window.WorkspaceModHost.attach(frame, current);
    view.append(frame);
  }
  document.dispatchEvent(new CustomEvent('workspace:toolbar',{detail:active.filter(node => node.kind === 'toolbar')}));
  syncAll();
  drawCatalog();
}
function selectSettings(page) {
  for (const tab of get('settings-tabs').querySelectorAll('[data-settings]')) {
    const selected = tab.dataset.settings === page;
    tab.setAttribute('aria-pressed',String(selected));
    tab.classList.toggle('active',selected);
    get('settings-' + tab.dataset.settings).hidden = !selected;
  }
  document.dispatchEvent(new CustomEvent('workspace:settings',{detail:page}));
}
function setSettings(open) {
  settings.hidden = !open;
  stage.hidden = open;
  openLibrary(false);
  get('open-settings').setAttribute('aria-expanded',String(open));
  if (open) selectSettings('mods');
  draw();
}
async function refresh() {
  const request = ++generation;
  try {
    const response = await fetch('/api/mods',{cache:'no-store'});
    if (!response.ok) throw Error('读取 Mod 列表失败。');
    const state = await response.json();
    await navigationReady;
    if (request !== generation) return;
    const unchanged = nodes.length && JSON.stringify(nodes) === JSON.stringify(state);
    nodes = state;
    get('workspace-error').hidden = true;
    if (!unchanged) draw();
  } catch (error) { if (request === generation) report(error); }
}
get('mods-expand').onclick = () => expandAllCatalog(true);
get('mods-collapse').onclick = () => expandAllCatalog(false);
get('import-web-mod').onclick = () => modFolder.click();
modFolder.onchange = importFolder;
removeDialog.addEventListener('close', () => {
  const key = selectedRemoval;
  selectedRemoval = null;
  if (key && removeDialog.returnValue === 'remove')
    changeMods('/api/web-mods/remove', {id:key}, '已从列表移除 Web Mod。源文件未删除。');
});
get('mod-all').title = '只控制内置和本机预装的 Mod';
get('mod-all').onchange = event => changeMods('/api/mods/all',{installed:event.target.checked});
get('open-settings').onclick = () => setSettings(settings.hidden);
get('close-settings').onclick = () => setSettings(false);
get('tool-switch').onclick = () => {
  openLibrary(!stage.classList.contains('nav-open'));
  tree.scrollTop = treeScroll;
  saveNavigation();
};
search.oninput = () => { treeScroll = 0; draw(); saveNavigation(); };
tree.addEventListener('scroll', () => {
  if (!tree.clientHeight || tree.scrollTop === treeScroll) return;
  treeScroll = tree.scrollTop;
  saveNavigation();
});
stage.addEventListener('keydown', event => {
  if (event.key === 'Escape' && stage.classList.contains('nav-open')) {
    openLibrary(false);
    saveNavigation();
    get('tool-switch').focus();
  }
});
get('settings-tabs').onclick = event => {
  const tab = event.target.closest('[data-settings]');
  if (tab) selectSettings(tab.dataset.settings);
};
updates.onmessage = refresh;
document.addEventListener('workspace:revision', refresh);
window.addEventListener('focus',refresh);
refresh();
