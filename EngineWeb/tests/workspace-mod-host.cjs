/* Two ordinary imports against the real V entry and a deterministic SKI test endpoint. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const {start,stop,isolatedEnvironment} = require('./workspace-mods.cjs');
const {attachNative,readyHost} = require('./workspace-host.cjs');

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'venus-sdk-test-'));
  const root = path.resolve(__dirname,'../mod-sdk');
  const dirs = [];
  for (const name of ['marker-preview','marker-rename']) {
    const target = path.join(root,'examples',name);
    assert.deepEqual(await fs.readFile(path.join(target,'workspace-host-client.js')),
      await fs.readFile(path.join(root,'workspace-host-client.js')), name + ' must ship the current SDK client');
    dirs.push(target);
  }
  const state = path.join(temp,'state');
  const env = {...await isolatedEnvironment(temp),VENUS_WORKSPACE_STATE:state};
  let app, browser;
  try {
    app = await start(state,env);
    env.VENUS_WORKSPACE_PORT = new URL(app.url).port;
    browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
    let name = '脚步01', revision = 7, writeCount = 0, selected = true;
    const calls = [];
    const native = await browser.newContext();
    await attachNative(native,env,undefined,params => {
      const route = 'projects/active/tracks/marker-tracks';
      const tag = '"fixture-project;' + revision + '"';
      if (params.action === 'invalidate') return {success:true,owner:params.owner,generation:1};
      if (params.action === 'poll') return calls[Number(params.ticket)];
      let body, status = 200;
      if (params.method === 'PATCH') {
        assert.equal(params.path,route+'/6/cycle-markers/12');
        assert.deepEqual(Object.keys(params.body),['description']);
        if (params.ifMatch !== tag) status = 412;
        else { name=params.body.description; revision++; writeCount++; }
      } else {
        assert.equal(params.method,'GET');
        if (params.path === 'projects/active/revision') body = {uuid:'fixture-project'};
        else if (params.path === route) body = [{id:6}];
        else {
          assert.ok([route+'/6/cycle-markers',route+'/6/cycle-markers/12'].includes(params.path));
          body = [{id:12,description:name,selected}];
        }
      }
      calls.push({success:true,status,body,etag:tag});
      return {success:true,ticket:String(calls.length-1)};
    });
    const file = await native.newPage();
    const shell = await readyHost(file);
    const button = (doc,name) => doc.getByRole('button',{name,exact:true});
    const consent = () => button(shell,'允许本次操作');
    const row = id => shell.locator('#mod-catalog [data-id="' + id + '"]');
    await button(shell,'设置').click();
    await shell.locator('#mod-all').check();
    for (const [index,id,label] of [
      [0,'sdk-marker-preview','SDK 循环标记预览'],[1,'sdk-marker-rename','SDK 循环标记改名']
    ]) {
      await shell.locator('#web-mod-folder').setInputFiles(dirs[index]);
      await button(row(id),'启用 '+label).click();
      await button(row(id),'停用 '+label).waitFor();
    }
    await button(shell,'完成').click();
    const open = async (doc,id,label) => {
      await doc.locator('#workspace-tabs [data-id="tools"]').click();
      await doc.locator('#tool-search').fill(label);
      await doc.locator('#workspace-tree [data-id="'+id+'"]').click();
      const frame = doc.locator('#workspace-view iframe[data-id="'+id+'"]');
      await frame.waitFor();
      assert.equal(await frame.getAttribute('sandbox'),'allow-scripts');
      return frame.contentFrame();
    };
    let preview = await open(shell,'sdk-marker-preview','SDK 循环标记预览');
    await button(preview,'读取选中的循环标记').click();
    await button(shell,'拒绝').click();
    await preview.getByText('DENIED',{exact:true}).waitFor();
    assert.equal(calls.length,0);
    await button(preview,'读取选中的循环标记').click();
    await consent().click();
    await preview.getByText('脚步01',{exact:true}).waitFor();
    assert.equal(await preview.locator('h1').evaluate(() => typeof window.venusPanelBridge),'undefined');
    const edit = await open(shell,'sdk-marker-rename','SDK 循环标记改名');
    async function getTarget(expected) {
      await button(edit,'获取目标').click();
      await consent().click();
      await edit.locator('option').filter({hasText:expected}).waitFor({state:'attached'});
    }
    await getTarget('脚步01');
    await edit.getByLabel('新名字').fill('木地板_01');
    await button(edit,'应用一个改名').click();
    await consent().waitFor();
    revision++; // The fixture user edited/switches context while consent was open.
    await consent().click();
    await edit.getByText('PROJECT_CHANGED',{exact:true}).waitFor();
    assert.equal(writeCount,0);
    await getTarget('脚步01');
    await button(edit,'应用一个改名').click();
    await consent().click();
    await edit.getByText('已改名',{exact:true}).waitFor();
    assert.equal(writeCount,1);
    assert.equal(name,'木地板_01');
    preview = await open(shell,'sdk-marker-preview','SDK 循环标记预览');
    await button(preview,'读取选中的循环标记').click();
    await consent().click();
    await preview.getByText('木地板_01',{exact:true}).waitFor();
    const browserPage = await browser.newPage();
    await browserPage.goto(app.url);
    const ordinary = await open(browserPage,'sdk-marker-preview','SDK 循环标记预览');
    await button(ordinary,'读取选中的循环标记').click();
    await ordinary.getByText('OPEN_IN_NUENDO',{exact:true}).waitFor();
    await button(shell,'设置').click();
    await button(row('sdk-marker-rename'),'停用 SDK 循环标记改名').click();
    await button(row('sdk-marker-rename'),'启用 SDK 循环标记改名').waitFor();
    assert.equal((await fetch(app.url+'/web-mods/sdk-marker-rename/index.html')).status,404);
    console.log('PASS two documented imports; V transport; denied, stale and confirmed operations; standalone denial and disable');
  } finally {
    if (browser) await browser.close();
    if (app) await stop(app.proc);
    await fs.rm(temp,{recursive:true, force:true});
  }
}
run().catch(error => { console.error(error); process.exitCode=1; });
