// Verify that the mounted tool alone refreshes from the on-disk frontend and backend.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {setTimeout:sleep} = require('node:timers/promises');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

async function freePort() {
  const socket = net.createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}
async function until(read, description) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await read().catch(() => false)) return;
    await sleep(60);
  }
  throw Error(description);
}
async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-tool-refresh-'));
  const copy = path.join(temp,'EngineWeb');
  let app, browser;
  try {
    await fs.cp(path.resolve(__dirname,'..'),copy,{recursive:true,filter:item=>!['tests','__pycache__'].includes(path.basename(item))});
    const port = await freePort();
    const env = {...process.env, LOCALAPPDATA:temp, HARKEN_WORKSPACE_ENGINE_PORT:String(port)};
    app = cp.spawn(process.env.PYTHON || 'python',['-B','-u','open_workspace.py','--port','0','--no-browser',
      '--state',path.join(temp,'catalog')],{env,cwd:copy,windowsHide:true,stdio:['ignore','pipe','inherit']});
    const [line] = await once(app.stdout,'data'), base = String(line).trim();
    for (const id of ['tools','engine','harken-engine','random-container']) {
      const response = await fetch(base+'/api/mods',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
        body:JSON.stringify({id,installed:true})});
      assert.equal(response.status,200);
    }
    browser = await chromium.launch(process.env.EDGE_EXE?{executablePath:process.env.EDGE_EXE}:{});
    const page = await browser.newPage();
    await page.goto(base);
    await page.locator('#workspace-tabs [data-id="tools"]').evaluate(el=>el.click());
    await page.locator('#workspace-tree section[data-id="engine"] > button').evaluate(el=>el.click());
    const tool = id => page.locator('#workspace-tree button[data-id="'+id+'"]');
    const select = id => tool(id).evaluate(el=>el.click());
    const heading = () => page.frames().find(frame=>frame.url().includes('/ski/engine.html'));
    const outer = await page.evaluate(()=>performance.timeOrigin);
    await select('harken-engine');
    await until(async()=>heading() && (await heading().evaluate(()=>window.VenusHarken?.status())).selected,'Engine failed to open');
    const started = await heading().evaluate(()=>performance.timeOrigin);
    await select('random-container');
    await until(async()=>page.frames().some(f=>f.url().includes('/randomcontainer/embedded')),'Random container failed to mount');
    await select('harken-engine');
    await sleep(300);
    assert.equal(await heading().evaluate(()=>performance.timeOrigin),started);
    await page.getByRole('button',{name:'↻ 刷新工作台'}).evaluate(el=>el.click());
    await until(async()=>heading() && (await heading().evaluate(()=>performance.timeOrigin))!==started,'Manual refresh kept the old tool document');
    await select('random-container');
    const html = path.join(copy,'features/engine_console/web/index.html');
    await fs.writeFile(html,(await fs.readFile(html,'utf8')).replace('<h1>Harken 引擎</h1>','<h1>Reload fixture</h1>'));
    await select('harken-engine');
    await until(async()=>await heading().locator('h1').textContent()==='Reload fixture','New frontend was not loaded on switch');
    const record = path.join(temp,'VenusSound/Workspace/engine/session.json');
    const version = async()=>JSON.parse(await fs.readFile(record,'utf8')).version;
    const before = await version();
    await fs.appendFile(path.join(copy,'features/engine_console/api.py'),'\n# Isolated backend refresh fixture.\n');
    await page.getByRole('button',{name:'↻ 刷新工作台'}).evaluate(el=>el.click());
    await until(async()=>await version()!==before && (await heading().evaluate(()=>window.VenusHarken?.status())).selected,'Backend failed to reconnect');
    assert.equal(await page.evaluate(()=>performance.timeOrigin),outer);
    console.log('PASS switching to unchanged page, manual tool refresh, frontend hot refresh, backend replacement with same outer document');
  } finally {
    if(browser) await browser.close();
    if(app?.pid && app.exitCode === null) {
      try { cp.execFileSync('taskkill',['/PID',String(app.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}); } catch {}
    }
    await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
