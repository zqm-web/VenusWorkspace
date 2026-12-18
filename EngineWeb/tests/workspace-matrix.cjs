// Exercise each Mod in its own minimal combination, across two browser profiles.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const {start,stop,isolatedEnvironment} = require('./workspace-mods.cjs');
const {until,alive,listener,healthy,openPage,toggle} = require('./workspace-lifetime.cjs');
const {engineControls,toolControls} = require('./workspace-catalog.cjs');

const tabControls = {agent:'#agent-inp',venus:'#search-inp','nuendo-commands':'#search-inp',ple:'#ple-filter-table'};
const drawer = {'execution-log':'#log-sidebar','project-status':'#proj-sidebar'};
const bundledIds = [
  'tools','agent','venus','nuendo-commands','ple','connection-status','pin','execution-log','project-status',
  'nuendo','nuendo-alignment','nuendo-edit','nuendo-batch','editing','engine',
  'event-node-align','sfx-align','distribute','skill-clock','sheet-naming','harken-arrangement',
  'harken-engine','random-container','xy-performance','sound-design','studio-web'
];
const frame = (page,id) => page.locator('#workspace-view iframe[data-id="' + id + '"]');
const tab = (page,id) => page.locator('#workspace-tabs [data-id="' + id + '"]');
const toolbar = (page,id) => page.locator('#workspace-toolbar [data-id="' + id + '"]');
const saved = async url => JSON.parse(await healthy(url + '/api/mods'));

function database(state) {
  const inspect = [
    'import json, pathlib, sqlite3, sys',
    'db = sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True)',
    'print(json.dumps([item[0] for item in db.execute("SELECT id FROM installed ORDER BY id")]))'
  ].join('\n');
  return JSON.parse(execFileSync(process.env.PYTHON || 'python',['-B','-c',inspect,path.join(state,'mods.sqlite3')],
    {encoding:'utf8',windowsHide:true}));
}
async function fixture(root, key) {
  const state = path.join(root,key);
  await fs.mkdir(state);
  const env = await isolatedEnvironment(state);
  const app = await start(state,env);
  return {state,env,app};
}
function lineage(node, catalog) {
  const chain = [];
  for (let item = node; item; item = catalog.find(n => n.id === item.parent)) chain.unshift(item);
  return chain;
}
async function checkState(f, catalog, installed) {
  const nodes = await saved(f.app.url);
  assert.deepEqual(database(f.state),[...installed].sort());
  for (const node of nodes) {
    assert.equal(node.installed,installed.has(node.id),node.id + ' installation');
    assert.equal(node.mounted,lineage(node,catalog).every(part => installed.has(part.id)),node.id + ' mount');
  }
}
function management(page) { return page.getByRole('button',{name:'设置',exact:true}); }
async function waitRow(page, id, installed) {
  const row = page.locator('#mod-catalog [data-id="' + id + '"]');
  await row.getByRole('button',{name:installed ? /^停用 / : /^启用 /,includeHidden:true}).waitFor({state:'attached',timeout:9000});
}
async function chooseTool(page, node, catalog) {
  const chain = lineage(node,catalog);
  await tab(page,chain[0].id).click();
  const groups = chain.slice(1,-1);
  for (const group of groups) {
    const control = page.locator('#workspace-tree section[data-id="' + group.id + '"] > button[aria-expanded]');
    if (await control.getAttribute('aria-expanded') !== 'true') await control.click();
  }
  if (node.kind === 'tool') await page.locator('#workspace-tree button[data-id="' + node.id + '"]').click();
}
async function showPage(page, node, catalog) {
  if (node.kind === 'tab') await tab(page,node.id).click();
  else await chooseTool(page,node,catalog);
  const wrapper = frame(page,node.id);
  await wrapper.waitFor();
  const doc = wrapper.contentFrame();
  let control;
  if (engineControls[node.page]) {
    const nested = doc.locator('iframe[data-tool="' + node.page + '"]');
    control = nested.contentFrame().locator(engineControls[node.page]);
  } else if (tabControls[node.page] || toolControls[node.page]) {
    if (node.kind === 'tool') await doc.locator('.tool-view.on[data-tool="' + node.page + '"]').waitFor();
    control = doc.locator(tabControls[node.page] || toolControls[node.page]);
  } else {
    // Source extensions have no product-specific control selector in this suite.
    const response = await page.request.get(new URL('/mod/' + node.id,page.url()).href);
    assert.equal(response.status(),200,node.id + ' page');
    control = doc.locator('body');
  }
  await control.waitFor({state:'attached',timeout:25000});
  if (node.kind === 'tab' || engineControls[node.page]) await control.waitFor({timeout:25000});
  return control;
}
async function activate(page, target, probe, catalog) {
  if (target.kind !== 'toolbar') {
    if (!probe.page) {
      // A new category can be empty until the user imports a Web Mod.
      await chooseTool(page,probe,catalog);
      const control = probe.kind === 'tab' ? tab(page,probe.id) :
        page.locator('#workspace-tree section[data-id="' + probe.id + '"] > button');
      await control.waitFor({state:'visible',timeout:9000});
      assert.ok((await control.innerText()).includes(probe.name));
      return;
    }
    const control = await showPage(page,probe,catalog);
    return control.evaluate(el => el.ownerDocument.defaultView.performance.timeOrigin);
  }
  const action = toolbar(page,target.id);
  await action.waitFor();
  if (drawer[target.id]) {
    if (!(await page.locator(drawer[target.id] + '.open').count())) await action.click();
    await page.locator(drawer[target.id] + '.open').waitFor();
    await action.click();
  } else if (target.id === 'pin') assert.ok(await action.isDisabled());
  else assert.match(await action.innerText(),/未连接/);
  return action.elementHandle();
}
async function vanished(page, target, probe) {
  if (target.kind === 'toolbar') await toolbar(page,target.id).waitFor({state:'detached'});
  else {
    await frame(page,probe.id).waitFor({state:'detached'});
    if (target.kind === 'tab') await tab(page,target.id).waitFor({state:'detached'});
    if (target.kind === 'group' || target.kind === 'category')
      await page.locator('#workspace-tree section[data-id="' + target.id + '"]').waitFor({state:'detached'});
  }
}
async function closeAndObserve(app, ports) {
  const listeners = ports.map(port => ({port,pid:listener(port)})).filter(handle => handle.pid);
  await until(() => app.proc.exitCode !== null && listeners.every(handle => !alive(handle.pid)),
    'workspace and module services to exit on their own',20000);
  assert.equal(app.proc.exitCode,0);
  for (const port of [Number(new URL(app.url).port),...ports]) assert.equal(listener(port),null,'listening on ' + port);
}

async function scenario(browser, f, target, catalog) {
  const viewer = await browser.newContext({viewport:{width:1140,height:900}});
  const manager = await browser.newContext({viewport:{width:1140,height:900}});
  const errors = [];
  const watch = ctx => ctx.on('page',page => page.on('pageerror',err => errors.push(err.stack || err.message)));
  watch(viewer); watch(manager);
  const peer = await viewer.newPage(), admin = await manager.newPage();
  const buttonDone = page => page.getByRole('button',{name:'完成',exact:true});
  const otherId = target.id === 'agent' ? 'venus' : 'agent';
  const other = catalog.find(n => n.id === otherId);
  const structure = !target.page && target.kind !== 'toolbar';
  const probe = structure ? catalog.find(n => n.kind === 'tool' && lineage(n,catalog).some(p => p.id === target.id)) ?? target : target;
  let app = f.app;
  try {
    await openPage(peer,app.url);
    await openPage(admin,app.url);
    await management(admin).click();
    const installed = new Set();
    // Deepest children first, including those waiting for a missing parent.
    const required = [...new Set([...lineage(probe,catalog)].reverse().map(n => n.id).concat(otherId))];
    for (const id of required) {
      await toggle(admin,id,true);
      installed.add(id);
      await checkState(f,catalog,installed);
      await waitRow(peer,id,true);
    }
    await buttonDone(admin).click();
    const preserved = await showPage(peer,other,catalog);
    await preserved.fill('state-' + target.id);
    const original = await activate(peer,target,probe,catalog);
    if (target.kind === 'toolbar') {
      await management(peer).click();
      await buttonDone(peer).click();
      assert.ok(await original.evaluate(el => el.isConnected));
    } else {
      await showPage(peer,other,catalog);
      if (probe.page) assert.equal(await frame(peer,probe.id).isVisible(),false);
      const returned = await activate(peer,target,probe,catalog);
      if (probe.page) assert.equal(returned,original,'Returning to ' + target.id + ' replaced its page instance');
    }
    await activate(admin,target,probe,catalog);
    await management(admin).click();
    let targetPort = null;
    if (engineControls[probe.page])
      targetPort = Number(probe.page === 'studio-web' ? f.env.HARKEN_STUDIO_WEB_PORT : f.env.HARKEN_WORKSPACE_ENGINE_PORT);
    await admin.bringToFront();
    await peer.evaluate(() => {
      window.matrixFocusEvents = 0;
      window.addEventListener('focus',() => { window.matrixFocusEvents++; });
    });
    await toggle(admin,target.id,false);
    installed.delete(target.id);
    await checkState(f,catalog,installed);
    await waitRow(peer,target.id,false);
    await Promise.all([vanished(admin,target,probe),vanished(peer,target,probe)]);
    assert.equal(await peer.evaluate(() => window.matrixFocusEvents),0,'Uninstall should reach the untouched profile');
    if (probe.page) assert.equal((await fetch(app.url + '/mod/' + probe.id)).status,404);
    if (target.kind === 'toolbar') assert.ok(await original.evaluate(el => !el.isConnected));
    const unaffected = await showPage(peer,other,catalog);
    assert.equal(await unaffected.inputValue(),'state-' + target.id);
    await unaffected.fill('still editable');
    assert.equal(await unaffected.inputValue(),'still editable');
    await toggle(admin,target.id,true);
    installed.add(target.id);
    await checkState(f,catalog,installed);
    await waitRow(peer,target.id,true);
    const remounted = await activate(peer,target,probe,catalog);
    if (probe.page) assert.notEqual(remounted,original,'Uninstalled document should be gone');
    if (targetPort) assert.ok(listener(targetPort),'Missing module service');
    await admin.close();
    assert.equal(app.proc.exitCode,null);
    await activate(peer,target,probe,catalog);
    const port = new URL(app.url).port;
    await peer.close();
    await closeAndObserve(app,targetPort ? [targetPort] : []);

    app = await start(f.state,f.env,port);
    f.app = app;
    const restored = await viewer.newPage();
    await openPage(restored,app.url);
    await checkState(f,catalog,installed);
    await waitRow(restored,target.id,true);
    await activate(restored,target,probe,catalog);
    await restored.close();
    await closeAndObserve(app,targetPort ? [targetPort] : []);
    assert.deepEqual(errors,[]);
    console.log('PASS ' + target.id + ' (' + target.kind + ')');
  } finally {
    await Promise.all([viewer.close(),manager.close()]);
    if (app.proc.exitCode === null && !app.proc.signalCode && alive(app.proc.pid)) await stop(app.proc);
  }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-matrix-'));
  const browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
  const first = await fixture(root,'catalog');
  try {
    const catalog = await saved(first.app.url);
    const available = new Set(catalog.map(node => node.id));
    assert.equal(available.size,catalog.length,'Duplicate Mod ID');
    for (const id of bundledIds) assert.ok(available.has(id),'Missing bundled Mod: ' + id);
    const ids = process.argv.slice(2);
    const jobs = ids.length ? ids.map(id => {
      const node = catalog.find(n => n.id === id);
      assert.ok(node,'Unknown Mod ' + id);
      return node;
    }) : catalog;
    let index = 0;
    const failures = [];
    async function worker() {
      while (index < jobs.length) {
        const offset = index++;
        const node = jobs[offset];
        const f = offset ? await fixture(root,node.id) : first;
        try { await scenario(browser,f,node,catalog); }
        catch (error) { failures.push(node.id + ': ' + error.stack); console.error('FAIL ' + failures.at(-1)); }
      }
    }
    await Promise.all(Array.from({length:Math.min(jobs.length,4)},worker));
    assert.equal(failures.length,0,failures.join('\n'));
    console.log('PASS ' + jobs.length + '/' + jobs.length +
      ' Mods: individual install, activation, return, cross-profile uninstall, unrelated use, reinstall, last close, restore');
  } finally {
    await browser.close();
    if (first.app.proc.exitCode === null && !first.app.proc.signalCode && alive(first.app.proc.pid)) await stop(first.app.proc);
    await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
