'use strict';
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const web = path.resolve(__dirname, '../../..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-accept-'));
const python = process.env.PYTHON || 'python';
const processes = [];
let browser;
async function until(check, message) {
  const limit = Date.now() + 15000;
  while (!await check()) {
    if (Date.now() > limit) throw Error(message);
    await sleep(10);
  }
}

function start(exe, args) {
  const proc = cp.spawn(exe, args, {cwd:web, windowsHide:true, stdio:['ignore','inherit','inherit'],
    env:{...process.env, LOCALAPPDATA:scratch, VENUS_ASSET_DB:path.join(scratch, 'assets.sqlite3')}});
  processes.push(proc);
  return proc;
}

async function run() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const regions = process.argv.includes('--regions');
  const quadrants = process.argv.includes('--quadrants');
  const clip = path.join(scratch, quadrants ? 'quadrant-tones.wav' : 'two-tones.wav');
  if (regions || quadrants) {
    const fixture = quadrants ? 'quadrant_audio.py' : 'region_audio.py';
    cp.execFileSync(python, [path.join(__dirname,fixture), 'fixture', clip]);
  }
  const picker = regions || quadrants ? 'from features.xy_performance import api; api.pick_source=lambda:__import__("sys").argv[1];' : '';
  const server = start(python, ['-B','-c', `import settings; settings.PORT=${port}; settings.ADDRESS='127.0.0.1:${port}'; settings.URL='${base}'; ${picker} from bridge import main; main()`,clip]);
  const session = path.join(scratch,'VenusSound','EngineWeb','session.json');
  await until(() => fs.existsSync(session) || server.exitCode !== null, 'Cannot launch bridge');
  const token = JSON.parse(fs.readFileSync(session)).token;
  browser = await chromium.launch(process.env.EDGE_EXE ? {executablePath:process.env.EDGE_EXE} : {});
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  // A second client keeps the Host running through the first client's disconnect.
  const observer = await context.newPage();
  await observer.goto(base + '/#' + token);
  const host = await observer.evaluate(() => window.VenusHarken.acquire());
  const page = await context.newPage();
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(...args) { super(...args); if (new URL(args[0]).pathname === '/control') window.testSocket = this; }
    };
    window.testPadEvents = [];
    for (const kind of ['pointerdown','pointerup']) {
      document.addEventListener(kind, event => {
        if (event.target.closest?.('#xy-pad')) {
          window.testPadEvents.push({kind, at:performance.timeOrigin + event.timeStamp});
        }
      },true);
    }
  });
  const replies = [];
  page.on('websocket', socket => {
    const queue = [];
    socket.on('framesent', frame => queue.push(JSON.parse(frame.payload)));
    socket.on('framereceived', frame => {
      const command = queue.shift();
      if (command?.action === 'xyPerformance') replies.push({command, reply:JSON.parse(frame.payload)});
    });
  });
  await page.goto(base + '/panel/#' + token);
  const select = id => page.locator(`#tool-nav-list .tw-item[data-tool="${id}"]`);
  await select('xy-performance').click();
  const ui = page.frameLocator('#xy-performance-card iframe');
  await ui.locator('#connect').click();
  const pad = ui.locator('#xy-pad');
  await until(async () => await pad.getAttribute('aria-disabled') === 'false', 'Pad did not become ready');
  const capture = process.env.HARKEN_LOOPBACK || path.join(path.dirname(host.active.path), 'harken_process_loopback_capture.exe');
  if (regions || quadrants) {
    const check = quadrants ? require('./quadrants.cjs') : require('./regions.cjs');
    return await check({ui, page, pad, scratch, until, replies, capture, pid:host.active.pid, start, python});
  }
  await pad.scrollIntoViewIfNeeded();
  const box = await pad.boundingBox();
  const move = x => page.mouse.move(box.x + box.width * x, box.y + box.height * .08);
  const wav = path.join(scratch, 'host.wav'), gate = wav + '.ready';
  const recorder = start(capture, ['--pid',String(host.active.pid),'--out',wav,'--seconds','24','--capture-ready-gate',gate]);
  const recorded = new Promise(resolve => recorder.once('exit',resolve));
  await until(() => fs.existsSync(gate), 'Capture was never ready');
  const origin = fs.statSync(gate).mtimeMs;
  const marks = {};
  const mark = key => { marks[key] = (Date.now() - origin) / 1000; };
  await sleep(300);
  await move(.015);
  mark('down'); await page.mouse.down();
  await until(() => replies.some(r => r.command.op === 'begin' && r.reply.result?.active), 'No active firing');
  const head = ui.locator('#playhead');
  await head.waitFor({state:'visible'});
  await head.evaluate(el => {
    window.waveSamples = [];
    window.waveTimer = setInterval(() => {
      if (!el.hidden) window.waveSamples.push({at:performance.now(), pct:parseFloat(el.style.left)});
    }, 60);
  });
  assert.equal(await pad.locator('#rolling-wave').count(), 0);
  const trail = pad.locator('#trail');
  const beforeDrag = await trail.evaluate(canvas => canvas.toDataURL());
  await sleep(12500);
  mark('fast'); await move(.985); await sleep(1000);
  assert.notEqual(beforeDrag, await trail.evaluate(canvas => canvas.toDataURL()));
  mark('slow'); await move(.015); await sleep(1000);
  mark('up'); await page.mouse.up();
  await head.waitFor({state:'hidden'});
  const samples = await head.evaluate(() => { clearInterval(window.waveTimer); return window.waveSamples; });
  const speeds = [], wraps = [];
  for (let i = 1; i < samples.length; i++) {
    const delta = samples[i].pct - samples[i-1].pct;
    if (delta < -50) wraps.push(i);
    else speeds.push(delta * 20 / (samples[i].at - samples[i-1].at));
  }
  assert.ok(wraps.length >= 3, 'Cursor did not wrap with the two-second loop');
  assert.ok(speeds.filter(v => v > .42 && v < .64).length > 60, 'Cursor did not advance at the slow rate');
  assert.ok(speeds.filter(v => v > 1.55 && v < 2.4).length >= 6, 'Cursor did not follow the fast rate');
  const held = replies.filter(r => ['begin','move'].includes(r.command.op));
  assert.equal(held.filter(r => r.command.op === 'begin').length,1);
  assert.ok(held.length >= 3 && held[0].reply.result.firing);
  assert.equal(new Set(held.map(r => r.reply.result.firing)).size,1, 'Dragging restarted playback');
  await sleep(480);
  mark('switchDown'); await page.mouse.down(); await sleep(520);
  mark('switch'); await select('distribute').press('Enter'); await sleep(450);
  assert.ok(await head.evaluate(el => el.hidden));
  await page.mouse.up();
  await select('xy-performance').click(); await move(.015);
  mark('disconnectDown'); await page.mouse.down(); await sleep(520);
  mark('disconnect'); await page.evaluate(() => window.testSocket.close()); await sleep(600);
  assert.ok(await head.evaluate(el => el.hidden));
  mark('finish'); await page.mouse.up();
  const padEvents = await pad.evaluate(() => window.testPadEvents);
  const presses = padEvents.filter(e => e.kind === 'pointerdown');
  assert.equal(presses.length,3);
  for (const [index,key] of ['down','switchDown','disconnectDown'].entries()) {
    marks[key] = (presses[index].at-origin)/1000;
  }
  marks.up = (padEvents.find(e => e.kind === 'pointerup').at-origin)/1000;
  const stillLive = await observer.evaluate(() => window.VenusHarken.status());
  assert.equal(stillLive.active.pid, host.active.pid);
  assert.equal(await recorded,0);
  const stats = cp.spawnSync(python,[path.join(__dirname,'loop_audio.py'),wav,JSON.stringify(marks)],{stdio:'inherit'});
  assert.equal(stats.status,0);
}

run().catch(err => { console.error(err); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  await Promise.all(processes.map(p => {
    if (p.exitCode !== null || p.signalCode) return;
    const done = new Promise(resolve => p.once('close',resolve));
    p.kill();
    return done;
  }));
  if (!process.exitCode) await fs.promises.rm(scratch,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  else console.error('Evidence:', scratch);
});
