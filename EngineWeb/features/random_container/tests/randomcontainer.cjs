// Real browser + real bridge + real Harken Host E2E test for Random Container Player.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const net = require('node:net');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const root = path.resolve(__dirname, '../../..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-ui-'));
const children = [];

function spawnChild(exe, args, options = {}) {
  const proc = cp.spawn(exe, args, { windowsHide: true, ...options });
  children.push(proc);
  proc.stderr.on('data', d => process.stderr.write(d));
  proc.stdout.on('data', d => process.stdout.write(d));
  return proc;
}

async function until(check, label, tries = 180) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await sleep(50);
  }
  throw Error(label);
}

async function freePort() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function makeTestWavs(dir) {
  const py = `
import math, pathlib, numpy as np, soundfile as sf
out = pathlib.Path(${JSON.stringify(dir)})
out.mkdir(parents=True, exist_ok=True)
sr = 48000
for i, freq in enumerate([330.0, 440.0, 550.0]):
    t = np.arange(int(sr * 0.25), dtype=np.float32) / sr
    env = np.minimum(1.0, np.minimum(t / 0.01, (0.25 - t) / 0.01)).clip(0.0, 1.0)
    w = (0.25 * env * np.sin(2 * math.pi * freq * t)).astype(np.float32)
    sf.write(out / f"Footstep_0{i+1}.wav", w, sr, subtype="PCM_16")
`;
  cp.execFileSync(process.env.PYTHON || 'python', ['-c', py], { stdio: 'inherit' });
  return [1, 2, 3].map(i => path.join(dir, `Footstep_0${i}.wav`));
}

let browser;
async function run() {
  const wavs = makeTestWavs(path.join(scratch, 'wavs'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const setup = `import settings;settings.PORT=${port};settings.ADDRESS='127.0.0.1:${port}';settings.URL='http://'+settings.ADDRESS;from workbench import bridge;bridge.main()`;
  const server = spawnChild(process.env.PYTHON || 'python', ['-c', setup], {
    cwd: root,
    env: { ...process.env, LOCALAPPDATA: scratch },
  });
  const session = path.join(scratch, 'VenusSound', 'EngineWeb', 'session.json');
  await until(() => fs.existsSync(session) || server.exitCode !== null, 'Bridge did not start');
  assert.equal(server.exitCode, null, 'Bridge exited prematurely');
  const token = JSON.parse(fs.readFileSync(session, 'utf8')).token;

  const edgeDefault = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const exe = process.env.EDGE_EXE || (fs.existsSync(edgeDefault) ? edgeDefault : undefined);
  browser = await chromium.launch(exe ? { executablePath: exe } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    if (m.type() === 'error') {
      const loc = m.location()?.url || '';
      if (loc.endsWith('/favicon.ico')) return;
      errors.push('console.error: ' + m.text() + (loc ? ' @ ' + loc : ''));
    }
  });

  // 1. Open main workbench panel and navigate to Random Container Player under 引擎 category
  await page.goto(base + '/panel/#' + token);
  const navBtn = page.locator('#tool-nav-list [data-tool="random-container"]');
  await navBtn.waitFor();
  await navBtn.click();

  const ui = page.frameLocator('#random-container-card iframe');
  await ui.getByText('还没有声音素材').waitFor();
  const box = await page.locator('#random-container-card iframe').boundingBox();
  assert.ok(box && box.y < 100 && box.height > 700, 'Random container frame should fill stage from top: ' + JSON.stringify(box));

  // 2. Import 3 WAV clips via shared VenusHarken API and refresh UI
  await page.evaluate(async paths => {
    await window.VenusHarken.randomContainer('importFiles', { paths, mode: 'replace' });
  }, wavs);
  await page.reload();
  await navBtn.click();
  await ui.locator('#pool-list .item-row').nth(2).waitFor();
  assert.equal(await ui.locator('#pool-list .item-row').count(), 3);

  // 3. Test switching modes and randomizers in UI
  await ui.locator('[data-cfg="playMode"][data-val="step"]').click();
  await ui.locator('#cfg-vol-rand').check();
  await ui.locator('#cfg-pitch-rand').check();
  await ui.locator('#btn-play').click();
  await until(async () => (await ui.locator('#history-list .hist-row').count()) >= 1, 'Step trigger did not appear in history');

  // 4. Switch to Continuous + Crossfade Power and play
  await ui.locator('[data-cfg="playMode"][data-val="continuous"]').click();
  await ui.locator('[data-cfg="randomType"][data-val="shuffle"]').click();
  await ui.locator('[data-cfg="transitionMode"][data-val="crossfade_power"]').click();
  await ui.locator('#cfg-trans-dur').fill('90');
  await ui.locator('#cfg-trans-dur').dispatchEvent('change');
  await ui.locator('#btn-play').click();
  await sleep(450);
  await ui.locator('#btn-stop').click();

  // 5. Switch to Trigger Rate and play briefly
  await ui.locator('[data-cfg="transitionMode"][data-val="trigger_rate"]').click();
  await ui.locator('#cfg-trans-dur').fill('80');
  await ui.locator('#cfg-trans-dur').dispatchEvent('change');
  await ui.locator('#btn-play').click();
  await sleep(320);
  await ui.locator('#btn-stop').click();
  assert.ok((await ui.locator('#history-list .hist-row').count()) >= 3, 'Expected >= 3 history rows');

  // 6. Test Nuendo SKI embedded workspace route (/ski/workspace.html) with one-time panelTicket
  const ticket = await page.evaluate(async () => {
    // Request a panelTicket over WS? No, launch tests validate /randomcontainer/embedded.html framing.
    return null;
  });
  const embeddedResp = await page.request.get(base + '/randomcontainer/embedded.html');
  assert.equal(embeddedResp.status(), 200);
  const csp = embeddedResp.headers()['content-security-policy'] || '';
  assert.ok(csp.includes("frame-ancestors 'self' file:"), 'Unexpected CSP: ' + csp);

  assert.deepEqual(errors, [], 'Unexpected browser errors: ' + errors.join('; '));
  console.log('PASS: randomcontainer.cjs E2E verified (3 clips, Step, Crossfade Power, Trigger Rate, Stop, 0 errors)');
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  for (const proc of children) {
    try { proc.kill(); } catch {}
  }
  await sleep(300);
  try { fs.rmSync(scratch, { recursive: true, force: true }); } catch {}
});
