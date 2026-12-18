// Exercise the installed panel HTML, real ticket connector, non-destructive iframe refresh,
// automatic UI-asset hot refresh, and old/new Python services.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {pathToFileURL} = require('node:url');
const {setTimeout: sleep} = require('node:timers/promises');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const repo = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'venus-refresh-'));
const engine = path.join(temp, 'EngineWeb');
const panel = path.join(temp, 'VenusSKI/Source/panel');
const state = path.join(temp, 'VenusSound/EngineWeb');
let browser, legacy, env, connector, lastAction, lastConnectorError;

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
function replace(file, before, after) {
  const source = fs.readFileSync(file, 'utf8');
  assert(source.includes(before), `Expected "${before}" in ${file}`);
  fs.writeFileSync(file, source.replace(before, after));
}
function openConnector(requestObj = {action: 'open'}) {
  if (!connector) connector = cp.spawn('python', [path.join(engine, 'ski_tool.py')], {env, windowsHide: true});
  const msg = Buffer.from(JSON.stringify(requestObj));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(msg.length);
  return new Promise((resolve, reject) => {
    let reply = Buffer.alloc(0);
    const timer = setTimeout(() => { cleanup(); reject(Error('connector timeout')); }, 8000);
    function cleanup() {
      clearTimeout(timer);
      connector.stdout.off('data', receive);
    }
    function receive(data) {
      reply = Buffer.concat([reply, data]);
      if (reply.length < 4 || reply.length < 4 + reply.readUInt32LE(0)) return;
      cleanup();
      const result = JSON.parse(reply.subarray(4));
      lastAction = requestObj.action;
      lastConnectorError = result.error;
      resolve(result);
    }
    connector.stdout.on('data', receive);
    connector.stdin.write(Buffer.concat([header, msg]));
  });
}
async function status(page, predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const frame = page.frames().find(f => f.url().includes('/xy/embedded.html'));
    if (frame) {
      const value = await frame.evaluate(async () => {
        const s = await window.VenusHarken.xyPerformance('status');
        return {
          count: s.targets?.length || 0,
          quadrants: Object.keys(s.quadrants || {}).length,
          release: s.releaseMs ?? null,
          heading: document.querySelector('h1')?.textContent || '',
        };
      }).catch(() => null);
      if (value && predicate(value)) return value;
    }
    await sleep(100);
  }
  const log = path.join(state,'startup.log');
  const error = fs.existsSync(log) ? fs.readFileSync(log,'utf8').split(/\r?\n/).filter(s => /^[\w.]+Error:/.test(s)).pop() : '';
  throw Error('Expected XY controls missing: ' + await page.locator('#prolayer-status').innerText() +
    ' (connector ' + lastAction + ', ' + (lastConnectorError || error || 'no reported error') + (error ? '; ' + error : '') + ')');
}
async function run() {
  const port = await freePort();
  env = {...process.env, LOCALAPPDATA: temp, HARKEN_WORKBENCH_BASE_PORT: String(port)};
  const archive = path.join(temp, 'legacy.zip');
  cp.execFileSync('git', ['archive', '-o', archive, '0304b07', 'EngineWeb', 'VenusSKI/Source/panel', 'tools/srf_parser.py'], {cwd: process.env.WORKSPACE_LEGACY_REPOSITORY || repo});
  cp.execFileSync('python', ['-m', 'zipfile', '-e', archive, temp]);
  // The archived version predates the dedicated legacy template filename.
  const legacyTemplate = path.join(panel, 'legacy-panel.html');
  fs.copyFileSync(path.join(panel, 'index.html'), legacyTemplate);
  replace(path.join(engine, 'settings.py'), 'PORT = 48765', 'PORT = ' + port);
  replace(path.join(panel, 'tools/prolayer-workspace.js'), ':48765', ':' + port);
  legacy = cp.spawn('python', [path.join(engine, 'bridge.py')], {env, windowsHide: true});
  for (let i = 0; i < 100 && !fs.existsSync(path.join(state, 'session.json')); i++) await sleep(80);

  browser = await chromium.launch({executablePath: process.env.EDGE_EXE});
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.exposeFunction('localRequest', async msg => {
    const {capability, params} = JSON.parse(msg);
    return capability === 'Local Tool' && params.toolId === 'prolayer'
      ? openConnector(params.request || {action: 'open'})
      : {success: false};
  });
  await page.addInitScript(() => {
    if (location.protocol !== 'file:') return;
    if (!localStorage.getItem('venus_tool')) localStorage.setItem('venus_tool', 'xy-performance');
    const webview = new EventTarget();
    webview.postMessage = async raw => {
      const result = await window.localRequest(raw);
      webview.dispatchEvent(new MessageEvent('message', {data: JSON.stringify({callId: JSON.parse(raw).callId, result})}));
    };
    window.chrome.webview = webview;
  });

  await page.goto(pathToFileURL(legacyTemplate).href);
  await status(page, s => s.count === 0);

  // Upgrade code on disk while legacy service is still running
  connector.stdin.end();
  connector = null;
  for (const [from, to] of [['EngineWeb', engine], ['VenusSKI/Source/panel', panel]]) {
    fs.cpSync(path.join(repo, from), to, {recursive: true, filter: p => path.basename(p) !== '__pycache__'});
  }
  const start = Date.now();
  await page.reload();
  const first = await status(page, s => s.count === 14 && s.quadrants === 4);
  assert.equal(legacy.exitCode, null);
  console.log('Legacy still alive; same window now has 14 targets and 4 quadrants in', Date.now() - start, 'ms');

  // Verify outer SKI panel state is preserved across workbench refresh (no location.reload()!)
  await page.evaluate(() => { document.getElementById('agent-inp').value = 'outer-panel-preserved'; });

  const recordPath = path.join(state, `session-${port + 1}.json`);
  const peer = await page.context().newPage();
  const token = JSON.parse(fs.readFileSync(recordPath, 'utf8')).token;
  await peer.goto(`http://127.0.0.1:${port + 1}/xy/#${token}`);
  assert.equal(await peer.evaluate(async () => (await window.VenusHarken.xyPerformance('status')).releaseMs), 18);

  // Save disk preset, verify peer sees it on new status, then reset for default test
  const xyFrame = () => page.frames().find(f => f.url().includes('/xy/embedded.html'));
  await xyFrame().evaluate(() => window.VenusHarken.xyPerformance('configure', {releaseMs: 271}));
  assert.ok(fs.existsSync(path.join(state, 'xy_performance/preset.json')), 'Disk preset was not written');
  await xyFrame().evaluate(() => window.VenusHarken.xyPerformance('configure', {resetPreset: true}));

  const paramFile = path.join(engine, 'features/xy_performance/parameters.py');
  replace(paramFile, 'DEFAULT_RELEASE_MS = 18', 'DEFAULT_RELEASE_MS = 37');
  const updated = Date.now();
  await page.getByRole('button', {name: /刷新工作台/}).click();
  await status(page, s => s.release === 37);
  assert.equal(await page.evaluate(() => document.getElementById('agent-inp').value), 'outer-panel-preserved');
  await peer.waitForFunction(async () => {
    try { return (await window.VenusHarken.xyPerformance('status')).releaseMs === 37; }
    catch { return false; }
  }, null, {timeout: 10000});
  console.log('Non-destructive refresh loaded changed backend in', Date.now() - updated, 'ms');

  // Repeat refresh without changes: same bridge session reused
  const record = fs.readFileSync(recordPath, 'utf8');
  await page.getByRole('button', {name: /刷新工作台/}).click();
  await status(page, s => s.release === 37);
  assert.equal(fs.readFileSync(recordPath, 'utf8'), record);

  // Verify frontend-only static edit is detected automatically on tool switch without restarting backend
  await sleep(1300);
  replace(path.join(engine, 'features/xy_performance/web/index.html'), '<h1>XY 演奏器</h1>', '<h1>XY 演奏器 · 热更新验证</h1>');
  await page.locator('#tool-nav-list .tw-item[data-tool="distribute"]').click();
  await page.locator('#tool-nav-list .tw-item[data-tool="xy-performance"]').click();
  await status(page, s => s.heading.includes('热更新验证'));
  assert.equal(fs.readFileSync(recordPath, 'utf8'), record, 'Frontend-only refresh unnecessarily restarted Python bridge');
  assert.equal(first.count, 14);
}
run().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  if (connector) connector.stdin.end();
  if (legacy) legacy.kill();
  if (env && fs.existsSync(path.join(engine, 'workbench/version.py'))) {
    cp.execFileSync('python', ['-c', [
      'from launch import retire, live_session',
      'from settings import BASE_PORT',
      'for p in (BASE_PORT, BASE_PORT + 1):',
      '    s = live_session(p)',
      '    if s and s.get("version"): retire(p, s)',
    ].join('\n')], {cwd: engine, env, windowsHide: true});
  }
  await sleep(250);
  fs.rmSync(temp, {recursive: true, force: true, maxRetries: 4});
});
