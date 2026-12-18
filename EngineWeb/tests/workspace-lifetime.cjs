// Windows acceptance test. Only the disposable browser is crashed deliberately.
// Services must exit on their own before their PID and port checks can pass.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

async function until(check, description, timeout = 16000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await sleep(100);
  } while (Date.now() < deadline);
  throw Error('Timed out: ' + description);
}
function alive(pid) {
  try { process.kill(pid,0); return true; }
  catch (err) { if (err.code === 'ESRCH') return false; throw err; }
}
function listener(port) {
  const rows = execFileSync('netstat.exe',['-ano','-p','tcp'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/);
  for (const row of rows) {
    const [,local,remote,,pid] = row.trim().split(/\s+/);
    if (local === '127.0.0.1:' + port && remote === '0.0.0.0:0') return Number(pid);
  }
  return null;
}
async function freePort() {
  const probe = net.createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}
async function healthy(url) {
  const res = await fetch(url,{headers:{Connection:'close'},signal:AbortSignal.timeout(2500)});
  assert.equal(res.status,200,url);
  return res.text();
}
function presence(page, origin) {
  return page.waitForResponse(res => res.url() === origin + '/workspace-presence' &&
    res.status() === 200 && res.headers()['content-type']?.startsWith('text/event-stream'),{timeout:12000});
}
async function openPage(page, url) {
  await Promise.all([presence(page,url),page.goto(url)]);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
}
async function popup(page, url, features) {
  const created = page.waitForEvent('popup');
  await page.evaluate(([target,options]) => { window.open(target,'_blank',options); },[url,features]);
  return created;
}
async function windowId(browser, page) {
  const tab = await page.context().newCDPSession(page);
  const {targetInfo} = await tab.send('Target.getTargetInfo');
  await tab.detach();
  const session = await browser.newBrowserCDPSession();
  const {windowId} = await session.send('Browser.getWindowForTarget',{targetId:targetInfo.targetId});
  await session.detach();
  return windowId;
}
async function toggle(page, id, install) {
  const row = page.locator('#mod-catalog [data-id="' + id + '"]');
  await row.getByRole('button',{name:install ? /^启用 / : /^停用 /}).click();
  await row.getByRole('button',{name:install ? /^停用 / : /^启用 /}).waitFor();
}
async function studioView(page) {
  await page.locator('#workspace-tabs [data-id="tools"]').click();
  await page.locator('#tool-search').fill('Harken Studio Web');
  await page.locator('#workspace-tree button[data-id="studio-web"]').click();
  const nested = page.frameLocator('#workspace-view iframe[data-id="studio-web"]').frameLocator('iframe[data-tool="studio-web"]');
  await nested.locator('#switchProject').waitFor();
}
async function autoExit(startTime, servers) {
  for (const service of servers) assert.ok(alive(service.pid),'Missing process before grace period: ' + service.name);
  const checkAt = startTime + 3500;
  await sleep(Math.max(0,checkAt - Date.now()));
  for (const service of servers) assert.ok(alive(service.pid),'Exited before grace period: ' + service.name);
  await Promise.all(servers.map(async service => {
    await until(() => !alive(service.pid) && (!service.process || service.process.exitCode !== null),
      service.name + ' automatic process exit');
    assert.equal(listener(service.port),null,service.name + ' listener still open');
    if (service.process) assert.equal(service.process.exitCode,0);
    console.log(service.name + ' released its PID and port in ' + ((Date.now()-startTime)/1000).toFixed(1) + ' s');
  }));
}

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-lifetime-'));
  const profile = path.join(temp,'edge-profile');
  const studioPort = await freePort();
  const studioOrigin = 'http://127.0.0.1:' + studioPort;
  const env = {...process.env,LOCALAPPDATA:temp,APPDATA:temp,HARKEN_STUDIO_WEB_PORT:String(studioPort)};
  const started = [];
  let edge, edgePid, browser, app;
  async function start(port = 0) {
    app = spawn(process.env.PYTHON || 'python',['-B','open_workspace.py','--no-browser','--port',String(port),
      '--state',path.join(temp,'workspace')],{cwd:path.join(__dirname,'..'),env,windowsHide:true,stdio:['ignore','pipe','inherit']});
    started.push(app);
    const [output] = await Promise.race([
      once(app.stdout,'data',{signal:AbortSignal.timeout(10000)}),
      once(app,'exit').then(([code]) => { throw Error('Workspace failed to start (' + code + ')'); })
    ]);
    const url = output.toString().trim();
    return {name:'Workspace',process:app,pid:app.pid,port:Number(new URL(url).port),url};
  }
  try {
    let workspace = await start();
    const origin = workspace.url;
    const identity = await healthy(origin + '/workspace-identity');
    // Connecting without Playwright's focus override preserves real tab visibility.
    edge = spawn(process.env.EDGE_EXE || chromium.executablePath(),['--headless=new','--remote-debugging-port=0',
      '--user-data-dir=' + profile,'--no-first-run','--disable-background-networking','--disable-popup-blocking','about:blank'],
      {windowsHide:true,stdio:'ignore'});
    const debugPort = await until(async () => {
      try { return (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]; }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
    },'isolated browser debugger');
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + debugPort,{noDefaults:true});
    const control = await browser.newBrowserCDPSession();
    const {processInfo} = await control.send('SystemInfo.getProcessInfo');
    edgePid = processInfo.find(info => info.type === 'browser').id;
    await control.detach();
    const context = browser.contexts()[0];
    const first = context.pages()[0];
    await openPage(first,origin);
    const catalog = JSON.parse(await healthy(origin + '/api/mods'));
    const chain = [];
    for (let node = catalog.find(n => n.id === 'studio-web'); node; node = catalog.find(n => n.id === node.parent))
      chain.unshift(node.id);
    assert.ok(chain.length >= 2);
    await first.getByRole('button',{name:'设置',exact:true}).click();
    for (const id of chain) await toggle(first,id,true);
    await first.getByRole('button',{name:'完成'}).click();
    await Promise.all([presence(first,studioOrigin),studioView(first)]);
    const firstStudio = {name:'Studio after uninstall',port:studioPort,pid:listener(studioPort)};
    assert.ok(firstStudio.pid);

    await Promise.all([presence(first,origin),first.reload()]);
    await Promise.all([presence(first,studioOrigin),studioView(first)]);
    assert.equal(listener(studioPort),firstStudio.pid,'Reload restarted Studio');
    const background = await popup(first,'about:blank','');
    await background.bringToFront();
    await until(() => first.evaluate(() => document.hidden),'Workspace actually entering the background');
    const studioDoc = first.frames().find(frame => frame.url().startsWith(studioOrigin + '/'));
    assert.ok(await studioDoc.evaluate(() => document.hidden));
    await sleep(7200);
    assert.equal(await healthy(origin + '/workspace-identity'),identity);
    assert.ok(alive(firstStudio.pid));
    assert.equal(listener(studioPort),firstStudio.pid);
    console.log('Reload and 7 s in an actual hidden tab preserved both processes');

    await first.bringToFront();
    const second = await popup(first,origin,'popup,width=900,height=720');
    assert.notEqual(await windowId(browser,first),await windowId(browser,second));
    await studioView(second);
    // The second window takes the per-origin stream after the first holder closes.
    await Promise.all([presence(second,origin),presence(second,studioOrigin),first.close()]);
    await sleep(6200);
    assert.equal(await healthy(origin + '/workspace-identity'),identity);
    assert.equal(listener(studioPort),firstStudio.pid);
    console.log('Closing the first of two windows kept Workspace and Studio available');

    await second.getByRole('button',{name:'设置',exact:true}).click();
    let lastClose = Date.now();
    await toggle(second,'studio-web',false);
    await autoExit(lastClose,[firstStudio]);
    assert.equal(await healthy(origin + '/workspace-identity'),identity);
    await toggle(second,'studio-web',true);
    await second.getByRole('button',{name:'完成'}).click();
    await Promise.all([presence(second,studioOrigin),studioView(second)]);
    const secondStudio = {name:'Studio after last window',port:studioPort,pid:listener(studioPort)};
    assert.ok(secondStudio.pid);
    lastClose = Date.now();
    await second.close();
    await autoExit(lastClose,[workspace,secondStudio]);

    workspace = await start(workspace.port);
    assert.equal(await healthy(origin + '/workspace-identity'),identity);
    await openPage(background,origin);
    assert.ok(JSON.parse(await healthy(origin + '/api/mods')).find(n => n.id === 'studio-web').mounted);
    await Promise.all([presence(background,studioOrigin),studioView(background)]);
    const afterCrash = {name:'Studio after browser crash',port:studioPort,pid:listener(studioPort)};
    assert.ok(afterCrash.pid);
    const crashed = once(browser,'disconnected');
    lastClose = Date.now();
    execFileSync('taskkill.exe',['/PID',String(edgePid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    await crashed;
    await autoExit(lastClose,[workspace,afterCrash]);
    console.log('PASS Workspace and Studio auto-exit, same-profile relaunch and abrupt browser death');
  } finally {
    // Failure-only cleanup of our disposable processes; reached after all exit assertions.
    if (browser?.isConnected()) {
      const control = await browser.newBrowserCDPSession();
      await control.send('Browser.close').catch(() => {});
    }
    if (edge && edge.exitCode === null && !edge.signalCode && alive(edge.pid)) edge.kill('SIGKILL');
    for (const proc of started) {
      if (proc.exitCode === null && !proc.signalCode && alive(proc.pid)) {
        execFileSync('taskkill.exe',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
      }
    }
    await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:240});
  }
}
module.exports = {until,alive,listener,healthy,openPage,toggle};
if (require.main === module) main().catch(error => {console.error(error); process.exitCode = 1;});
