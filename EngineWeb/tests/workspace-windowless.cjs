// Exercise the Windows launchers without opening the user's default browser.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const {isolatedEnvironment} = require('./workspace-mods.cjs');
const {until,alive,listener,openPage,healthy} = require('./workspace-lifetime.cjs');

async function captureLaunch(cwd, env, temp, launcher) {
  const capture = await fs.mkdtemp(path.join(temp,'capture-'));
  const result = path.join(capture,'open.json');
  await fs.writeFile(path.join(capture,'sitecustomize.py'), [
    'import ctypes, json, os, webbrowser',
    'from pathlib import Path',
    'def capture(url):',
    '    file = Path(__file__).with_name("open.json")',
    '    data = dict(url=url, pid=os.getpid(), console=ctypes.windll.kernel32.GetConsoleWindow())',
    '    file.with_suffix(".tmp").write_text(json.dumps(data))',
    '    file.with_suffix(".tmp").replace(file)',
    '    return True',
    'webbrowser.open = capture'
  ].join('\n'));
  const options = {cwd, env:{...env,PYTHONPATH:[capture,env.PYTHONPATH].filter(Boolean).join(path.delimiter)},
    windowsHide:true,stdio:'ignore',timeout:8000};
  if (launcher === 'VenusWorkspace.vbs') {
    execFileSync('wscript.exe',['//B','//Nologo',launcher],options);
  } else {
    execFileSync(process.env.ComSpec,['/d','/c','call "' + launcher + '"'],{...options,windowsVerbatimArguments:true});
  }
  const record = await until(async () => {
    try { return JSON.parse(await fs.readFile(result,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  },launcher + ' browser request');
  assert.equal(record.console,0,launcher + ' must not attach the server to a console');
  return record;
}

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'workspace-gui-'));
  const cwd = path.resolve(__dirname,'..');
  const env = await isolatedEnvironment(temp);
  env.VENUS_WORKSPACE_STATE = path.join(temp,'state');
  delete env.VENUS_WORKSPACE_PORT;
  const browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
  try {
    const first = await captureLaunch(cwd,env,temp,'VenusWorkspace.vbs');
    const port = Number(new URL(first.url).port);
    assert.equal(listener(port),first.pid);
    const a = await browser.newPage();
    await openPage(a,first.url);
    for (const launcher of ['VenusWorkspace.vbs','Open Workspace.cmd','Open Engine.cmd']) {
      const again = await captureLaunch(cwd,env,temp,launcher);
      assert.equal(again.url,first.url);
      await until(() => !alive(again.pid),launcher + ' duplicate exit');
      assert.equal(listener(port),first.pid);
    }
    const b = await browser.newPage();
    await openPage(b,first.url);
    await a.close();
    await b.waitForTimeout(7000);
    await healthy(first.url + '/api/mods');
    await b.close();
    await until(() => !alive(first.pid),'last page close',20000);
    assert.equal(listener(port),null);
    console.log('PASS GUI launch without console, both CMD aliases, reuse, last page exit');
  } finally {
    await browser.close();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
module.exports = {captureLaunch};
if (require.main === module) run().catch(error => {console.error(error);process.exitCode=1;});
