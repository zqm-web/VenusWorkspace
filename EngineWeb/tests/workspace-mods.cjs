// Exercise the real independent launcher in a disposable profile.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { exerciseCatalog } = require('./workspace-catalog.cjs');

async function freePort() {
  const socket = net.createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return String(port);
}
function launch(state, env, port = '0') {
  const ports = port === null ? [] : ['--port',port];
  return spawn(process.env.PYTHON || 'python', ['-B','open_workspace.py',...ports,'--no-browser','--state',state], {
    cwd:path.join(__dirname,'..'), stdio:['ignore','pipe','inherit'], windowsHide:true, env
  });
}
async function start(state, env, port) {
  const proc = launch(state, env, port);
  const [firstLine] = await Promise.race([
    once(proc.stdout,'data'), once(proc,'exit').then(() => { throw Error('Workspace failed to start'); })
  ]);
  return {proc, url:firstLine.toString().trim()};
}
async function stop(proc) {
  if (proc.exitCode !== null || proc.signalCode) return;
  const exited = once(proc,'exit');
  if (process.platform === 'win32') {
    execFileSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
  } else {
    proc.kill();
  }
  await exited;
}
async function retireEngine(state, env) {
  const service = path.join(state,'VenusSound','Workspace','engine');
  try {
    await fs.access(path.join(service,'session.json'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  // live_session checks the identity against our disposable token before retiring it.
  const script = [
    'from launch import live_session, retire',
    'from settings import BASE_PORT',
    'record = live_session(BASE_PORT)',
    'if record: retire(BASE_PORT, record)'
  ].join('\n');
  execFileSync(process.env.PYTHON || 'python',['-B','-c',script],{
    cwd:path.join(__dirname,'..'), env:{...env,HARKEN_WORKBENCH_SERVICE_DIR:service},windowsHide:true
  });
}
async function isolatedEnvironment(state) {
  const pythonPackages = execFileSync(process.env.PYTHON || 'python',
    ['-c','import site; print(site.getusersitepackages() if site.ENABLE_USER_SITE else "")'],
    {encoding:'utf8',windowsHide:true}).trim();
  const env = {...process.env, LOCALAPPDATA:state, APPDATA:state, VENUS_ASSET_DB:path.join(state,'assets.sqlite3'),
    PYTHONPATH:[process.env.PYTHONPATH,pythonPackages].filter(Boolean).join(path.delimiter),
    HARKEN_WORKBENCH_BASE_PORT:await freePort(), HARKEN_STUDIO_WEB_PORT:await freePort()};
  env.HARKEN_WORKBENCH_PORT = env.HARKEN_WORKBENCH_BASE_PORT;
  env.HARKEN_WORKSPACE_ENGINE_PORT = env.HARKEN_WORKBENCH_BASE_PORT;
  return env;
}
async function main() {
  const missing = execFileSync(process.env.PYTHON || 'python',
    ['-E','-S','workspace_engine.py','--ticket','test','random-container'],
    {cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true});
  assert.match(JSON.parse(missing).error,/Install Audio Dependencies\.cmd/);
  const state = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-mods-'));
  const env = await isolatedEnvironment(state);
  let app, browser;
  try {
    app = await start(state,env);
    const duplicate = launch(state,env,new URL(app.url).port);
    try {
      const [code] = await once(duplicate,'exit',{signal:AbortSignal.timeout(5000)});
      assert.equal(code,0,'Opening the same workspace twice should reuse its listener');
    } finally {
      await stop(duplicate);
    }
    browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
    const context = await browser.newContext({viewport:{width:1120,height:760}});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    const actions = name => page.getByRole('button',{name,exact:true});
    async function click(name) { await actions(name).click(); }
    async function visible(name) { await actions(name).waitFor(); }
    const route = () => fetch(app.url+'/mod/event-node-align');
    async function expandAlignment() {
      for (const id of ['nuendo','nuendo-alignment']) {
        const group = page.locator('#workspace-tree section[data-id="' + id + '"] > button.tw-group-hd');
        await group.waitFor();
        if (await group.getAttribute('aria-expanded') !== 'true') await group.click();
      }
    }
    await page.goto(app.url);
    assert.equal(await page.title(),'VenusWorkspace');
    await page.locator('.titlebar .tb-title').getByText('VenusWorkspace',{exact:true}).waitFor();
    assert.equal(await page.locator('.titlebar .tb-logo').innerText(),'V');
    assert.equal(await page.getByRole('button').count(),1);
    await visible('设置');
    assert.equal(await page.locator('iframe').count(),0);
    assert.equal((await route()).status,404);
    assert.equal((await fetch(app.url+'/panel/tools/node-align.js')).status,404);
    await click('设置');
    await click('API 设置');
    await page.locator('#sp-provider').waitFor();
    await click('系统');
    await page.locator('#sp-xmlpath').waitFor();
    await page.locator('#sp-xmlpath').fill('test-keycommands.xml');
    await page.locator('#settings-sys').getByText('保存',{exact:true}).click();
    await click('设置');
    await click('系统');
    assert.equal(await page.locator('#sp-xmlpath').inputValue(),'test-keycommands.xml');
    await click('Mod 管理');
    await click('启用 Event 节点对齐');
    await visible('停用 Event 节点对齐');
    assert.equal((await route()).status,404);
    await click('启用 对齐');
    await click('启用 Nuendo');
    await click('启用 工具');
    await visible('停用 工具');
    await click('完成');
    await click('工具');
    await expandAlignment();
    const leaf = page.locator('#workspace-tree section[data-id="nuendo"] section[data-id="nuendo-alignment"] button[data-id="event-node-align"]');
    await leaf.click();
    const frame = page.frameLocator('iframe[title="Event 节点对齐"]');
    await frame.getByRole('heading',{name:'Event 节点对齐'}).waitFor();
    await frame.getByRole('radio',{name:'时间线位置',exact:true}).check();
    await frame.locator('#node-align-time').fill('2.75');
    await frame.locator('#node-align-time').press('Tab');
    await frame.getByText('0:02.750',{exact:false}).first().waitFor();
    const reference = await context.newPage();
    const original = path.join(__dirname,'../../VenusSKI/Source/panel/legacy-panel.html');
    await reference.goto(pathToFileURL(original).href);
    const originalTools = await reference.evaluate(source => {
      const doc = new DOMParser().parseFromString(source,'text/html');
      return Array.from(doc.querySelectorAll('.tool-view[data-tool]'),item => ({page:item.dataset.tool,name:item.dataset.name}));
    },await fs.readFile(original,'utf8'));
    await reference.evaluate(() => {
      if (document.getElementById('proj-sidebar').classList.contains('open')) toggleProjPanel();
      selectTool('node-align');
    });
    await reference.getByRole('radio',{name:'时间线位置',exact:true}).check();
    await reference.locator('#node-align-time').fill('2.75');
    await reference.locator('#node-align-time').press('Tab');
    async function style(locator, properties) {
      return locator.evaluate(async (element, keys) => {
        await Promise.all(element.getAnimations().map(animation => animation.finished));
        return keys.map(key => getComputedStyle(element).getPropertyValue(key));
      }, properties);
    }
    async function same(actual, original, properties) {
      assert.deepEqual(await style(actual,properties),await style(original,properties));
    }
    await same(page.locator('.titlebar'),reference.locator('.titlebar'),['height','background-color','padding']);
    await same(page.locator('.tb-logo'),reference.locator('.tb-logo'),['width','height','border','border-radius','background-color','font-weight']);
    if (process.env.WORKSPACE_SHOTS) await page.locator('.titlebar').screenshot({path:path.join(process.env.WORKSPACE_SHOTS,'workspace-titlebar.png')});
    for (const selector of ['.tb-logo','.tb-title']) {
      const element = page.locator(selector), original = reference.locator(selector);
      await same(element,original,['font-size','color','letter-spacing']);
      assert.equal((await element.boundingBox()).x,(await original.boundingBox()).x);
    }
    await same(actions('工具'),reference.locator('#tbn-tools'),['color','padding','border-bottom','font-family','font-size','height']);
    await same(page.locator('#tool-nav'),reference.locator('#tool-nav'),['width','background-color','border-right']);
    await same(frame.locator('.tv-step').first(),reference.locator('#node-align-card .tv-step').first(),['grid-template-columns','padding','column-gap']);
    if (process.env.WORKSPACE_SHOTS) await reference.screenshot({path:path.join(process.env.WORKSPACE_SHOTS,'original-tool.png')});
    await page.setViewportSize({width:390,height:700});
    await reference.setViewportSize({width:390,height:700});
    await same(page.locator('#tool-switch'),reference.locator('#tool-switch'),['height','background-color','padding']);
    await same(frame.locator('.tv-step').first(),reference.locator('#node-align-card .tv-step').first(),['grid-template-columns','padding']);
    await page.locator('#tool-switch').click();
    await page.locator('#tool-search').fill('节点');
    await leaf.click();
    assert.equal(await page.locator('#tool-switch').getAttribute('aria-expanded'),'false');
    await reference.setViewportSize({width:1120,height:760});
    await page.setViewportSize({width:1120,height:760});
    await page.locator('#tool-search').fill('');
    await reference.evaluate(() => switchTab('settings'));
    await click('设置');
    await click('API 设置');
    await same(page.locator('#settings-api .card'),reference.locator('#tabp-settings #tab-api .card'),['width','padding','background-color','border','border-radius']);
    await same(actions('API 设置'),reference.locator('#tabp-settings .sp-tab').first(),['height','padding','font-size','color','border-bottom']);
    if (process.env.WORKSPACE_SHOTS) {
      await reference.screenshot({path:path.join(process.env.WORKSPACE_SHOTS,'original-settings.png')});
      await page.screenshot({path:path.join(process.env.WORKSPACE_SHOTS,'workspace-api.png')});
    }
    await click('完成');
    await reference.close();
    if (process.env.WORKSPACE_SHOTS) await page.screenshot({path:path.join(process.env.WORKSPACE_SHOTS,'workspace-tool.png')});
    await page.reload();
    await visible('工具');
    await expandAlignment();
    await leaf.click();
    const peer = await page.context().newPage();
    await peer.goto(app.url);
    await peer.getByRole('button',{name:'设置',exact:true}).click();
    await peer.getByRole('button',{name:'停用 Nuendo',exact:true}).click();
    await page.locator('iframe').waitFor({state:'detached'});
    assert.equal((await route()).status,404);
    assert.equal((await fetch(app.url+'/panel/tools/node-align.js')).status,404);
    await click('设置');
    await visible('停用 Event 节点对齐');
    assert.equal(await page.getByText('等待父项挂载').count(),2);
    await click('启用 Nuendo');
    await visible('停用 Nuendo');
    await peer.close();
    await stop(app.proc);
    app = await start(state,env);
    await page.goto(app.url);
    await expandAlignment();
    await leaf.click();
    await frame.locator('#node-align-time-pane').waitFor({state:'attached'});
    await page.setViewportSize({width:390,height:700});
    await click('设置');
    if (process.env.WORKSPACE_SHOTS) await page.screenshot({path:path.join(process.env.WORKSPACE_SHOTS,'workspace-settings.png')});
    for (const name of ['Event 节点对齐','对齐','Nuendo','工具']) {
      await click('停用 '+name);
      await visible('启用 '+name);
    }
    await click('完成');
    await page.reload();
    assert.equal(await page.getByRole('button').count(),1);
    await visible('设置');
    assert.equal((await route()).status,404);
    await page.setViewportSize({width:1120,height:760});
    await exerciseCatalog(page,app.url,originalTools);
    assert.deepEqual(errors,[]);
    console.log('PASS blank start, settings, original panel parity, duplicate launch, restart, shared tools, 4 additional tabs, 4 toolbar Mods, remount and disable');
  } finally {
    if (browser) await browser.close();
    try {
      await retireEngine(state,env);
    } finally {
      if (app) await stop(app.proc);
      await fs.rm(state,{recursive:true,force:true,maxRetries:5,retryDelay:150});
    }
  }
}
module.exports = {start,stop,isolatedEnvironment};
if (require.main === module) main().catch(error => {console.error(error); process.exitCode = 1;});
