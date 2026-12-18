// Real file entry, Python connector, loopback server and browser documents.
// The only native substitute is WebView2's message endpoint in the trusted top document.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {pathToFileURL} = require('node:url');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const {isolatedEnvironment,stop} = require('./workspace-mods.cjs');
const {until,alive,listener,healthy,toggle} = require('./workspace-lifetime.cjs');

const {assertCenteredDialog} = require('./workspace-dialog-layout.cjs');
const root = path.resolve(__dirname,'..');
const entry = pathToFileURL(path.join(root,'../VenusSKI/Source/panel/index.html')).href;
const python = process.env.PYTHON || 'python';
const sheetUrl = 'https://workspace-fixture.feishu.cn/sheets/fixture?sheet=main';
const loginUrl = 'https://accounts.feishu.cn/workspace-fixture';
const button = (doc,name) => doc.getByRole('button',{name,exact:true});
const tab = (doc,id) => doc.locator('#workspace-tabs [data-id="' + id + '"]');
const mod = (doc,id) => doc.frameLocator('#workspace-view iframe[data-id="' + id + '"]');

async function freePort() {
  const socket = net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}
function connector(env, request) {
  const body = Buffer.from(JSON.stringify(request));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  const result = execFileSync(python,['-B','ski_tool.py'],{cwd:root,env,input:Buffer.concat([header,body]),windowsHide:true});
  assert.equal(result.byteLength,result.readUInt32LE(0) + 4);
  return JSON.parse(result.subarray(4).toString());
}
async function attachNative(context, env, openConnector = connector, handleHostRequest) {
  const trace = {reads:[], opens:0, polls:0};
  let opening;
  const header = ['样本名称'], sample = ['Fixture sound'];
  let feishuReply, hostReply;
  await context.exposeBinding('workspaceNativeTest',async (source,raw) => {
    assert.ok(source.frame === source.page.mainFrame() && source.frame.url() === entry);
    const request = JSON.parse(raw);
    if (request.type !== 'ipc') return {};
    const params = request.params || {};
    if (request.capability === 'Local Tool') {
      if (params.action === 'poll') {
        trace.polls++;
        assert.equal(params.localTicket,'test-local-ticket');
        return opening;
      }
      if (params.toolId === 'sheet-picker') {
        assert.match(params.request.frame,/^VenusSheet-[a-f0-9]{32}$/);
        assert.equal(params.request.url,sheetUrl);
        if (!source.page.frames().some(frame => frame.url() === sheetUrl)) return {success:true,state:'login'};
        return {success:true,state:'cell',address:'A2',name:sample[0]};
      }
      if (params.toolId === 'feishu') {
        const query = params.request;
        if (query.action === 'poll') return feishuReply;
        if (query.action === 'connect') {
          if (!query.secret) return {success:false,error:'appSecretRequired'};
          feishuReply = {success:true,connected:true,appId:query.appId,sessionId:'fixture-session',
            account:{name:'Fixture account',openId:'fixture-user',tenantKey:'fixture-tenant'}};
        } else {
          assert.equal(query.action,'request');
          assert.equal(query.method,'GET');
          const data = query.path.endsWith('/sheets/query') ?
            {sheets:[{sheet_id:'main',title:'Fixture sheet',grid_properties:{row_count:2,column_count:1}}]} :
            {valueRange:{values:query.path.endsWith('A2%3AA2') ? [sample] : [header,sample]}};
          feishuReply = {success:true,status:200,body:{code:0,data}};
        }
        return {success:true,ticket:'fixture-feishu'};
      }
      assert.equal(params.toolId,'prolayer');
      assert.equal(params.request.action,'openWorkspace');
      trace.opens++;
      opening = openConnector(env,params.request);
      return {success:true,localPending:true,localTicket:'test-local-ticket'};
    }
    if (request.capability === 'Host Request') {
      if (handleHostRequest) return handleHostRequest(params);
      if (params.action === 'invalidate') return {success:true,owner:params.owner,generation:1};
      if (params.action === 'poll') return hostReply;
      assert.equal(params.method,'GET');
      const body = params.path.endsWith('/revision') ? {uuid:'fixture-project'} :
        params.path.endsWith('/marker-tracks') ? [] : {projectPath:'fixture.npr'};
      hostReply = {success:true,status:200,body};
      return {success:true,ticket:'fixture-host'};
    }
    trace.reads.push({capability:request.capability,probe:params.probe,xmlPath:params.xmlPath,lease:params.lease});
    if (request.capability === 'Transport Info') {
      if (params.probe === 'first') await sleep(150);
      return {success:true,projectName:'Host round trip',sampleRate:48000,probe:params.probe};
    }
    if (request.capability === 'Project Snapshot') return {success:true,tracks:[{name:'private-track',type:'audio',index:0,events:[]}],sampleRate:48000};
    return {success:false,error:'Fixture does not execute host commands'};
  });
  await context.addInitScript(trustedEntry => {
    if (window !== top || location.href !== trustedEntry) return;
    if (!localStorage.getItem('venus_provider')) {
      localStorage.setItem('venus_provider','custom');
      localStorage.setItem('venus_apikey_custom','fixture-only-key');
      localStorage.setItem('venus_endpoint_custom','http://localhost:1/fixture');
      localStorage.setItem('venus_xmlpath','fixture-command-list.xml');
      localStorage.setItem('venus_node_align_handles',JSON.stringify({jobs:[],leases:['fixture-old-lease']}));
    }
    const native = new EventTarget();
    native.postMessage = async raw => {
      const result = await window.workspaceNativeTest(raw);
      native.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({callId:JSON.parse(raw).callId,result})}));
    };
    window.chrome.webview = native;
  },entry);
  return trace;
}
async function readyHost(page) {
  await page.goto(entry);
  await page.locator('#workspace').waitFor();
  const shell = page.frameLocator('#workspace');
  await button(shell,'设置').waitFor();
  assert.ok(await shell.locator('body').evaluate(() => !!window.venusPanelBridge));
  return shell;
}
async function readTransport(shell, connected) {
  await tab(shell,'venus').click();
  const view = mod(shell,'venus');
  await view.locator('#qe-cap').filter({hasText:'Transport Info'}).waitFor();
  await view.locator('.qe-btn').click();
  await view.locator('#qe-result').filter({hasText:connected ? 'Host round trip' : '未连接 Nuendo'}).waitFor();
  return view;
}

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-host-'));
  const port = await freePort(), origin = 'http://127.0.0.1:' + port;
  const state = path.join(temp,'workspace');
  const external = http.createServer((_req,res) => {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<!doctype html><h1>External fixture</h1>');
  }).listen(0,'127.0.0.1');
  await once(external,'listening');
  const env = {...await isolatedEnvironment(temp),VENUS_WORKSPACE_PORT:String(port),VENUS_WORKSPACE_STATE:state,
    EXAMPLE_ORIGIN:'http://127.0.0.1:' + external.address().port};
  const folder = path.join(state,'examples','example');
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,'mod.json'),JSON.stringify({
    id:'example',kind:'tab',name:'Example',page:'example',localFrames:true
  }));
  const app = spawn(python,['-B','tests/fixtures/workspace_host_mod.py','--no-browser'],{
    cwd:root, env, stdio:['ignore','pipe','inherit'],windowsHide:true
  });
  let browser, coldPid;
  try {
    const [line] = await Promise.race([once(app.stdout,'data'),once(app,'exit').then(() => {throw Error('Fixture failed to start');})]);
    assert.equal(line.toString().trim(),origin);
    browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
    const native = await browser.newContext(), standalone = await browser.newContext();
    const trace = await attachNative(native,env);
    const file = await native.newPage(), ordinary = await standalone.newPage();
    const errors = [];
    for (const page of [file,ordinary]) page.on('pageerror',err => errors.push(err.stack || err.message));
    await ordinary.goto(origin);
    const shell = await readyHost(file);
    for (const doc of [ordinary, shell]) {
      const hierarchy = id => doc.locator('#mod-catalog [data-id="' + id + '"]').evaluate(row => {
        const names = [];
        for (let item = row.closest('li'); item; item = item.parentElement.closest('li'))
          names.unshift(item.querySelector(':scope > .ws-catalog-row .ws-catalog-name').textContent);
        return names;
      });
      assert.deepEqual(await hierarchy('pin'),['顶栏','图钉']);
      for (const [id,name] of [['connection-status','连接状态'],['project-status','工程状态'],['execution-log','执行日志']])
        assert.deepEqual(await hierarchy(id),['工具','Nuendo','顶栏',name]);
    }
    const ticketUrl = await file.locator('#workspace').getAttribute('src');
    assert.equal(new URL(ticketUrl).origin,origin);
    assert.equal((await fetch(ticketUrl)).status,404,'Host entry must be consumed only once');
    assert.ok(trace.opens && trace.polls);
    assert.equal(await ordinary.evaluate(() => typeof window.venusPanelBridge),'undefined');
    await button(ordinary,'设置').click();
    for (const id of ['venus','connection-status','agent','nuendo-commands','tools','nuendo','nuendo-alignment','event-node-align','nuendo-batch','sheet-naming','example'])
      await toggle(ordinary,id,true);
    await button(ordinary,'完成').click();
    const status = doc => doc.locator('#workspace-toolbar [data-id="connection-status"]');
    await status(shell).filter({hasText:'已连接'}).waitFor();
    await status(ordinary).filter({hasText:'未连接'}).waitFor();
    await readTransport(shell,true);
    const before = trace.reads.length;
    await readTransport(ordinary,false);
    assert.equal(trace.reads.length,before);

    await tab(shell,'agent').click();
    const agent = mod(shell,'agent');
    await agent.locator('#agent-inp').waitFor();
    const first = mod(shell,'venus').locator('body').evaluate(() => callIPC('Transport Info',{probe:'first'}));
    const second = agent.locator('body').evaluate(() => callIPC('Transport Info',{probe:'second'}));
    assert.deepEqual((await Promise.all([first,second])).map(result => result.probe),['first','second']);

    assert.equal(await agent.locator('#api-provider').inputValue(),'custom');
    assert.equal(await agent.locator('#api-key').inputValue(),'');
    await button(shell,'设置').click();
    await shell.locator('[data-settings="api"]').click();
    assert.equal(await shell.locator('#sp-endpoint').inputValue(),'http://localhost:1/fixture');
    await shell.locator('#sp-apikey').fill('edited-fixture-key');
    await shell.locator('[onclick="saveSettings()"]').click();
    await until(async () => (await agent.locator('#api-key').inputValue()) === 'edited-fixture-key','settings update in Agent');
    assert.equal(await file.evaluate(() => localStorage.getItem('venus_apikey_custom')),'fixture-only-key');
    assert.equal(await shell.locator('body').evaluate(() => localStorage.getItem('venus_apikey_custom')),null);
    assert.equal(await shell.locator('body').evaluate(() => venusPanelSettings.getItem('venus_apikey_custom')),null);
    const checkPrivacy = await agent.locator('body').evaluate(async () => {
      const calls = [];
      window.fetch = async (url, options) => {
        calls.push(JSON.parse(options.body));
        const message = calls.length === 1
          ? {tool_calls:[{id:'test',function:{name:'Never_Run',arguments:'{}'}}]}
          : {content:'ok'};
        return Response.json({choices:[{message}]});
      };
      const share = document.querySelector('#agent-share');
      if (share.checked) throw Error('Sharing must be opt-in');
      for (const text of ['first','private-chat','last']) {
        if (text !== 'first') share.click();
        document.querySelector('#agent-inp').value = text;
        await sendAgent();
      }
      return calls;
    });
    assert.equal(checkPrivacy.length,3);
    assert.ok(!checkPrivacy[0].tools && !checkPrivacy[2].tools);
    assert.ok(checkPrivacy[1].tools.length);
    assert.match(JSON.stringify(checkPrivacy[1]),/private-track/);
    assert.doesNotMatch(JSON.stringify([checkPrivacy[0],checkPrivacy[2]]),/private-track|private-chat/);
    assert.ok(!trace.reads.some(item => item.capability === 'Never Run'));
    const isolated = await native.newPage();
    const isolatedShell = await readyHost(isolated);
    await tab(isolatedShell,'agent').click();
    assert.equal(await mod(isolatedShell,'agent').locator('#api-key').inputValue(),'');
    await isolated.close();
    await tab(shell,'nuendo-commands').click();
    await until(() => trace.reads.some(r => r.capability === 'List Commands' && r.xmlPath === 'fixture-command-list.xml'),'saved command XML');
    await tab(shell,'tools').click();
    await shell.locator('#tool-search').fill('Event 节点对齐');
    await shell.locator('#workspace-tree [data-id="event-node-align"]').click();
    await until(() => trace.reads.some(r => r.capability === 'Audio Session' && r.lease === 'fixture-old-lease'),'reclaim old file-panel lease');

    await file.route(sheetUrl, route => route.fulfill({contentType:'text/html',
      body:`<h1>Fixture spreadsheet</h1><a href="${loginUrl}">Sign in</a>`}));
    await file.route(loginUrl, route => route.fulfill({contentType:'text/html',body:`<a href="${sheetUrl}">Return to sheet</a>`}));
    await shell.locator('#tool-search').fill('飞书原表命名');
    await shell.locator('#workspace-tree [data-id="sheet-naming"]').click();
    const naming = mod(shell,'sheet-naming');
    await naming.locator('#marker-naming-settings > summary').waitFor();
    await naming.locator('#marker-naming-app').waitFor();
    await naming.locator('#marker-naming-url').fill(sheetUrl);
    await naming.locator('#marker-naming-app').fill('cli_fixture');
    await naming.locator('#marker-naming-settings details summary').click();
    await naming.locator('#marker-naming-connect').click();
    await naming.locator('#marker-naming-status').filter({hasText:'App Secret'}).waitFor();
    await naming.locator('#marker-naming-secret').fill('fixture-secret');
    await naming.locator('#marker-naming-connect').click();
    const original = naming.frameLocator('#sheet-naming-frame');
    await original.getByRole('link',{name:'Sign in'}).click({timeout:5000});
    await original.getByRole('link',{name:'Return to sheet'}).click();
    await original.getByRole('heading',{name:'Fixture spreadsheet'}).waitFor();
    await naming.locator('#sheet-naming-source').filter({hasText:'A2 · Fixture sound'}).waitFor();

    await tab(shell,'example').click();
    const unknown = shell.locator('#workspace-view iframe[data-id="example"]');
    assert.ok(!(await unknown.getAttribute('sandbox')).split(/\s+/).includes('allow-same-origin'));
    const unknownDoc = unknown.contentFrame();
    await unknownDoc.getByRole('heading',{name:'Independent module'}).waitFor();
    const foreign = unknownDoc.frameLocator('iframe').getByRole('heading',{name:'External fixture'});
    await foreign.waitFor();
    for (const locator of [unknownDoc.locator('body'),foreign])
      assert.equal(await locator.evaluate(() => typeof window.venusPanelBridge),'undefined');

    const importedSource = path.join(temp,'import-source');
    await fs.mkdir(importedSource);
    await fs.writeFile(path.join(importedSource,'mod.json'),
      JSON.stringify({id:'host-web-test',name:'导入隔离测试',parent:'nuendo-batch',entry:'index.html'}));
    await fs.writeFile(path.join(importedSource,'index.html'),
      '<h1>未启动</h1><script>document.querySelector("h1").textContent="隔离 Web 已运行"</script>');
    await button(shell,'设置').click();
    await shell.locator('#web-mod-folder').setInputFiles(importedSource);
    const imported = shell.locator('#mod-catalog [data-id="host-web-test"]');
    await imported.getByRole('button',{name:'启用 导入隔离测试'}).click();
    await imported.getByRole('button',{name:'停用 导入隔离测试'}).waitFor();
    await button(shell,'完成').click();
    await tab(shell,'tools').click();
    await shell.locator('#tool-search').fill('导入隔离测试');
    await shell.locator('#workspace-tree button[data-id="host-web-test"]').click();
    const importedFrame = shell.locator('#workspace-view iframe[data-id="host-web-test"]');
    const isolatedHeading = importedFrame.contentFrame().getByRole('heading',{name:'隔离 Web 已运行'});
    await isolatedHeading.waitFor();
    assert.equal(await importedFrame.getAttribute('sandbox'),'allow-scripts');
    assert.equal(await isolatedHeading.evaluate(() => typeof window.venusPanelBridge),'undefined');
    await button(shell,'设置').click();
    await imported.getByRole('button',{name:'移除 导入隔离测试'}).click();
    const dialog = shell.getByRole('dialog',{name:'移除「导入隔离测试」？'});
    await dialog.waitFor();
    await assertCenteredDialog(dialog);
    if (process.env.WORKSPACE_UI_SHOTS) await file.screenshot({path:path.join(process.env.WORKSPACE_UI_SHOTS,'mod-dialog-v-entry.png')});
    await button(shell,'取消').click();
    await dialog.waitFor({state:'hidden'});
    await imported.waitFor();
    await imported.getByRole('button',{name:'移除 导入隔离测试'}).click();
    await button(shell,'确认移除').click();
    await importedFrame.waitFor({state:'detached'});
    assert.ok(await fs.stat(path.join(importedSource,'index.html')));
    await toggle(shell,'venus',false);
    await tab(ordinary,'venus').waitFor({state:'detached',timeout:10000});
    assert.equal((await fetch(origin + '/mod/venus')).status,404);
    await toggle(shell,'venus',true);
    await button(shell,'完成').click();
    await readTransport(ordinary,false);
    await ordinary.close();
    await sleep(6500);
    assert.equal(app.exitCode,null,'Closing the browser stopped the hosted workspace');
    await readTransport(shell,true);
    const survivor = await standalone.newPage();
    await survivor.goto(origin);
    await mod(survivor,'venus').locator('#qe-cap').waitFor();
    await tab(shell,'tools').click();
    await shell.locator('#tool-search').fill('');
    const group = (doc,id) => doc.locator('#workspace-tree section[data-id="' + id + '"] > button.tw-group-hd');
    await group(shell,'nuendo').click();
    await group(shell,'nuendo-alignment').click();
    await shell.locator('button[data-id="event-node-align"]').click();
    await group(shell,'nuendo-alignment').click();
    await file.close();
    await sleep(6500);
    assert.equal(app.exitCode,null,'Closing the hosted window stopped the independent browser');
    await readTransport(survivor,false);
    await survivor.close();
    await until(() => app.exitCode !== null,'last document to release fixture Workspace');
    assert.equal(app.exitCode,0);
    assert.equal(listener(port),null);

    // Only the real file entry and connector start this second, stock service.
    const cold = await native.newPage();
    const coldShell = await readyHost(cold);
    coldPid = listener(port);
    assert.ok(coldPid && coldPid !== app.pid);
    await mod(coldShell,'event-node-align').getByRole('heading',{name:'Event 节点对齐'}).waitFor();
    assert.equal(await tab(coldShell,'tools').getAttribute('aria-pressed'),'true');
    assert.equal(await group(coldShell,'nuendo').getAttribute('aria-expanded'),'true');
    assert.equal(await group(coldShell,'nuendo-alignment').getAttribute('aria-expanded'),'false');
    await readTransport(coldShell,true);
    await cold.close();
    await until(() => !alive(coldPid),'cold-started Workspace automatic exit');
    assert.equal(listener(port),null);
    assert.deepEqual(errors,[]);
    console.log('PASS real file entry, connector, ticket consumption, native read and reply routing, public and unknown frame isolation, shared Mods and final close');
  } finally {
    if (browser) await browser.close();
    external.closeAllConnections();
    await new Promise(resolve => external.close(resolve));
    if (app.exitCode === null && !app.signalCode && alive(app.pid)) await stop(app);
    if (coldPid && alive(coldPid) && listener(port) === coldPid) process.kill(coldPid);
    await fs.rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  }
}
if (require.main === module) main().catch(err => { console.error(err); process.exitCode = 1; });
module.exports = {attachNative, readyHost};
