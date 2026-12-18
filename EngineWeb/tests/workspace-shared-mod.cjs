// Test a single committed checkout through the normal browser and file-host entry points.
// Only the disposable clone is edited; the input repository and user settings are never changed.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const label = '点击"插入"添加过滤条件';
const fileName = 'VenusSKI/Source/panel/js/ple.js';

async function seeLabel(shell, expected) {
  await shell.locator('#workspace-tabs button[data-id="ple"]').click();
  const page = shell.frameLocator('#workspace-view iframe[data-id="ple"]');
  const cell = page.locator('#ple-filter-tbody td').filter({hasText:expected});
  await cell.waitFor({state:'visible'});
  assert.equal(await cell.textContent(),expected);
}

async function run(source = path.resolve(__dirname,'../..')) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-shared-mod-'));
  const clone = path.join(temp,'checkout'), state = path.join(temp,'profile');
  const fork = path.join(temp,'本地 Fork');
  let browser, app;
  let before, file;
  let stop;
  try {
    execFileSync('git',['clone','--quiet','--no-hardlinks',source,clone],{windowsHide:true});
    execFileSync('git',['clone','--quiet','--no-hardlinks',source,fork],{windowsHide:true});
    const tests = path.join(clone,'EngineWeb','tests');
    const {isolatedEnvironment,start,stop:stopApp} = require(path.join(tests,'workspace-mods.cjs'));
    const {toggle,until} = require(path.join(tests,'workspace-lifetime.cjs'));
    const {attachNative,readyHost} = require(path.join(fork,'EngineWeb/tests/workspace-host.cjs'));
    stop = stopApp;
    const env = await isolatedEnvironment(state);
    env.VENUS_WORKSPACE_STATE = state;
    delete env.VENUS_WORKSPACE_PORT;
    delete env.HARKEN_WORKSPACE_ENGINE_PORT;
    delete env.HARKEN_STUDIO_WEB_PORT;
    app = await start(state,env,null);
    const tool = execFileSync('pwsh',['-NoProfile','-File',path.join(clone,'EngineWeb/install_ski_tool.ps1'),
      '-StateDirectory',path.join(temp,'LocalTools')],{encoding:'utf8',windowsHide:true}).trim();
    function openConnector(environment, request, args = []) {
      const body = Buffer.from(JSON.stringify(request)), header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      const answer = execFileSync(tool,args,{env:environment,input:Buffer.concat([header,body]),windowsHide:true});
      assert.equal(answer.readUInt32LE(0),answer.length-4);
      return JSON.parse(answer.subarray(4));
    }
    browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
    const regular = await browser.newContext(), native = await browser.newContext();
    const trace = await attachNative(native,env,(environment,request) =>
      openConnector(environment,request,['--workspace-engine',path.join(fork,'EngineWeb')]));
    const installed = await regular.newPage(), web = await regular.newPage(), host = await native.newPage();
    await installed.goto(app.url);
    const defaultEntry = openConnector(env,{action:'openWorkspace'});
    assert.equal(new URL(defaultEntry.url).origin,app.url);
    await (await fetch(defaultEntry.url)).text();
    const shell = await readyHost(host);
    const forkUrl = new URL(await host.locator('#workspace').getAttribute('src')).origin;
    assert.notEqual(forkUrl,app.url);
    // Observe the URL handed to the browser by the unmodified standalone command.
    const capture = path.join(temp,'capture');
    await fs.mkdir(capture);
    await fs.writeFile(path.join(capture,'sitecustomize.py'),
      'import webbrowser\nwebbrowser.open = lambda url: print(url, flush=True)\n');
    const launchUrl = execFileSync(process.env.ComSpec,['/d','/c','call "Open Workspace.cmd"'],{
      cwd:path.join(fork,'EngineWeb'),env:{...env,PYTHONPATH:[capture,env.PYTHONPATH].filter(Boolean).join(path.delimiter)},
      encoding:'utf8',windowsHide:true,windowsVerbatimArguments:true,timeout:10000}).trim();
    assert.equal(launchUrl,forkUrl);
    await web.goto(launchUrl);
    assert.equal(await web.evaluate(()=>typeof window.venusPanelBridge),'undefined');
    await web.locator('#open-settings').click();
    await installed.locator('#open-settings').click();
    await shell.locator('#open-settings').click();
    const code = async page => {
      const label = page.locator('#workspace-code');
      await label.waitFor({state:'visible'});
      return (await label.innerText()).match(/[0-9A-F]{8}$/)[0];
    };
    assert.equal(await code(shell),await code(web));
    assert.notEqual(await code(installed),await code(web));
    const sample = path.join(fork,'EngineWeb/mod-sdk/examples/sample-counter');
    await web.locator('#web-mod-folder').setInputFiles(sample);
    const counter = '#mod-catalog [data-id="sample-counter"]';
    await shell.locator(counter).waitFor();
    assert.equal(await installed.locator(counter).count(),0);
    assert.ok(!(await (await fetch(app.url + '/api/mods')).json()).some(n => n.id === 'sample-counter'));
    await installed.locator('#close-settings').click();
    await shell.locator('#close-settings').click();
    console.log('PASS shared Web Mod and matching workspace codes in fork and V, isolated bundled workspace');
    await toggle(web,'ple',true);
    await web.locator('#close-settings').click();
    await Promise.all([seeLabel(web,label),seeLabel(shell,label)]);

    file = path.join(fork,fileName);
    before = await fs.readFile(file,'utf8');
    assert.equal(before.split(label).length,2,'The visible PLE message must have one source');
    const changed = label + ' · ' + randomUUID();
    await fs.writeFile(file,before.replace(label,changed),'utf8');
    assert.equal(execFileSync('git',['diff','--name-only'],{cwd:fork,encoding:'utf8'}).trim(),fileName);

    // Reload through each original entry; the file page must negotiate a new host ticket.
    await web.reload();
    const reconnected = await readyHost(host);
    await Promise.all([seeLabel(web,changed),seeLabel(reconnected,changed)]);
    await installed.reload();
    await seeLabel(installed,label);
    const restored = openConnector(env,{action:'openWorkspace'});
    assert.equal(new URL(restored.url).origin,app.url);
    await (await fetch(restored.url)).text();
    assert.ok(trace.opens >= 2 && trace.polls >= 2,'Both file entry loads must go through the local connector');
    await browser.close(); browser = null;
    await until(()=>app.proc.exitCode!==null,'Workspace exit after both clients close',20000);
    console.log('PASS bundled and fork concurrent, registered connector switch and restore, standalone command reuse, one PLE edit visible only in both fork windows');
  } finally {
    if (browser) await browser.close();
    if (app && app.proc.exitCode===null && !app.proc.signalCode) await stop(app.proc);
    if (before !== undefined) await fs.writeFile(file,before,'utf8');
    await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
run(process.argv[2]).catch(err=>{console.error(err);process.exitCode=1;});
