// The running catalog supplies Mod IDs and parent relationships. Original tool
// cards supply the independent list of pages that must survive the migration.
const assert = require('node:assert/strict');
const {exercisePrivateControls} = require('./workspace-private-controls.cjs');

const engineControls = {
  'harken-engine':'#acquire',
  prolayer:'#library-title',
  'random-container':'#btn-import-files',
  'xy-performance':'#xy-pad',
  'sound-design':'#projects-title',
  'studio-web':'#switchProject'
};
const toolControls = {
  'sheet-naming':'#sheet-naming-source',
  'skill-clock':'[data-clock="targetSkill"]',
  'harken-arrangement':'#harken-frame-status',
  'node-align':'#node-align-time',
  'sfx-align':'#tc2-charge-kw',
  distribute:'#tc2-dist-exec'
};

async function exerciseCatalog(page, url, originalTools) {
  const catalog = async () => {
    const response = await fetch(url + '/api/mods');
    assert.equal(response.status,200);
    return response.json();
  };
  const nodes = await catalog();
  const tools = nodes.filter(node => node.kind === 'tool');
  const tabs = nodes.filter(node => node.kind === 'tab' && node.page);
  const toolbar = nodes.filter(node => node.kind === 'toolbar');
  const top = nodes.find(node => node.kind === 'tab' && node.name === '工具');
  const byId = new Map(nodes.map(node => [node.id,node]));
  const byPage = new Map(tools.map(node => [node.page,node]));
  assert.ok(!byId.has('marker-naming'));
  if (byId.has('prolayer')) assert.equal(byId.get('prolayer').hostFrame,'engine');
  assert.equal(byId.get('editing').name,'综合编辑');
  assert.equal(byId.get('nuendo-edit').name,'编辑');
  const button = label => page.getByRole('button',{name:label,exact:true});
  const modRoute = node => fetch(url + '/mod/' + encodeURIComponent(node.id));
  const frameElement = node => page.locator('#workspace-view iframe[data-id="' + node.id + '"]');
  const frame = node => frameElement(node).contentFrame();
  const selectTab = node => page.locator('#workspace-tabs [data-id="' + node.id + '"]').click();
  assert.equal(originalTools.length,11);
  assert.deepEqual(tools.filter(node => node.id !== 'prolayer').map(node => node.page).sort(), originalTools.map(tool => tool.page).sort());
  assert.deepEqual(tabs.map(node => node.id).sort(),['agent','nuendo-commands','ple','venus']);
  assert.deepEqual(toolbar.map(node => node.id).sort(),['connection-status','execution-log','pin','project-status']);
  assert.ok(nodes.every(node => !node.installed && !node.mounted));
  for (const node of [...tools,...tabs]) assert.equal((await modRoute(node)).status,404,node.name);
  for (const node of tools) {
    let root = node;
    while (root.parent) root = byId.get(root.parent);
    assert.equal(root.id,top.id,node.name);
  }

  async function toggle(node, install) {
    const row = page.locator('#mod-catalog [data-id="' + node.id + '"]');
    await row.getByRole('button',{name:install ? /^启用 / : /^停用 /}).click();
    await row.getByRole('button',{name:install ? /^停用 / : /^启用 /}).waitFor();
  }
  async function selectTool(node) {
    await selectTab(top);
    await page.locator('#tool-search').fill(node.name);
    await page.locator('#workspace-tree button[data-id="' + node.id + '"]').click();
    await frameElement(node).waitFor();
  }
  await button('设置').click();
  const all = page.getByRole('checkbox',{name:'All',exact:true});
  const count = installed => page.getByText('预装项已启用 ' + installed + ' / ' + nodes.length,{exact:true});
  await count(0).waitFor();
  await all.click();
  await count(nodes.length).waitFor();
  assert.ok(await all.isChecked());
  assert.ok((await catalog()).every(node => node.installed && node.mounted));
  await all.click();
  await count(0).waitFor();
  for (const node of nodes) await toggle(node,true);
  await count(nodes.length).waitFor();
  assert.ok(await all.isChecked(),'Each installed Mod must also appear in the combined workspace');
  await button('完成').click();
  for (const source of originalTools) {
    const node = byPage.get(source.page);
    await selectTool(node);
    if (engineControls[node.page]) {
      const nested = frame(node).locator('iframe[data-tool]');
      await nested.waitFor({timeout:30000});
      await nested.contentFrame().locator(engineControls[node.page]).waitFor({timeout:30000});
    } else {
      await frame(node).locator('.tool-view.on[data-tool="' + node.page + '"]').waitFor();
      await frame(node).locator(toolControls[node.page]).waitFor({state:'attached'});
    }
    assert.equal(await frameElement(node).getAttribute('src'),'/mod/' + node.id);
  }

  const agent = byId.get('agent'), venus = byId.get('venus'), commands = byId.get('nuendo-commands'), ple = byId.get('ple');
  await exercisePrivateControls(page, url, async id => {
    const node = byId.get(id);
    if (node.kind === 'tab') await selectTab(node);
    else await selectTool(node);
    return frame(node);
  });
  const alignment = byPage.get('node-align');
  await selectTool(alignment);
  const alignmentFrame = frame(alignment);
  await alignmentFrame.getByRole('radio',{name:'时间线位置',exact:true}).check();
  await alignmentFrame.locator('#node-align-time').fill('4.25');
  await alignmentFrame.locator('#node-align-time').press('Tab');
  await selectTab(agent);
  await frame(agent).locator('#agent-inp').fill('保留这份草稿');
  await selectTab(venus);
  await frame(venus).getByPlaceholder('搜索能力名称或描述...').fill('Transport');
  await selectTab(commands);
  await frame(commands).getByPlaceholder('搜索 Nuendo 指令...').fill('marker');
  await selectTab(ple);
  const filters = frame(ple).locator('#ple-filter-tbody tr:not(.ple-empty-row)');
  await frame(ple).locator('#ple-filter-table').waitFor();
  const before = await filters.count();
  await frame(ple).getByText('插入',{exact:true}).first().click();
  assert.equal(await filters.count(),before + 1);
  await selectTab(agent);
  assert.equal(await frame(agent).locator('#agent-inp').inputValue(),'保留这份草稿');
  await selectTab(top);
  await frameElement(alignment).waitFor();
  assert.equal(Number(await alignmentFrame.locator('#node-align-time').inputValue()),4.25);

  const actions = page.locator('#workspace-toolbar');
  assert.equal(await actions.locator('[data-id]').count(),4);
  assert.match(await actions.locator('[data-id="connection-status"]').innerText(),/未连接/);
  assert.equal(await actions.locator('[data-id="pin"]').isDisabled(),true);
  for (const [id,sidebar] of [['execution-log','#log-sidebar'],['project-status','#proj-sidebar']]) {
    const trigger = actions.locator('[data-id="' + id + '"]');
    await trigger.click();
    await page.locator(sidebar + '.open').waitFor();
    await trigger.click();
    await page.locator(sidebar + '.open').waitFor({state:'detached'});
  }

  await button('设置').click();
  const xy = byPage.get('xy-performance');
  await toggle(xy,false);
  assert.ok(await all.evaluate(input => input.indeterminate));
  assert.equal(await frameElement(xy).count(),0);
  assert.equal((await modRoute(xy)).status,404);
  assert.equal((await fetch(url + '/engine-tools/xy-performance/mount.js')).status,404);
  const open = await fetch(url + '/api/engine-tools/xy-performance/open',{
    method:'POST', headers:{Origin:url,'Content-Type':'application/json'}, body:'{}'
  });
  assert.equal(open.status,404,'Uninstalled tool must not accept new connections');
  assert.ok((await catalog()).filter(node => node.id !== xy.id).every(node => node.mounted));
  await all.click();
  await count(nodes.length).waitFor();
  await toggle(top,false);
  const suspended = (await catalog()).filter(node => node.kind === 'tool');
  assert.ok(suspended.every(node => node.installed && !node.mounted));
  for (const node of tools) {
    assert.equal(await frameElement(node).count(),0,node.name);
    assert.equal((await modRoute(node)).status,404,node.name);
  }
  for (const node of tabs) assert.equal((await modRoute(node)).status,200,node.name);
  await toggle(top,true);
  await button('完成').click();
  await selectTool(alignment);
  await frame(alignment).getByRole('heading',{name:'Event 节点对齐'}).waitFor();
  await button('设置').click();
  await all.click();
  await count(0).waitFor();
  assert.equal(await all.isChecked(),false);
  await button('完成').click();
  assert.equal(await page.locator('#workspace-view iframe').count(),0);
  assert.equal(await actions.locator('[data-id]').count(),0);
  for (const node of [...tools,...tabs]) assert.equal((await modRoute(node)).status,404,node.name);
  assert.equal(await page.getByRole('button').count(),1);
  assert.ok((await catalog()).every(node => !node.installed && !node.mounted));
}
module.exports = {exerciseCatalog,engineControls,toolControls};
