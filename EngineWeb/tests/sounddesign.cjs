// Drive the drawing page from the normal workspace entry and check what the kit stored.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const net = require('node:net');
const {setTimeout:sleep} = require('node:timers/promises');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const root = path.resolve(__dirname, '..');
const python = process.env.PYTHON || 'python';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sound-design-ui-'));
const shots = process.env.SOUND_DESIGN_SHOTS || scratch;
const env = {...process.env, LOCALAPPDATA:scratch};
delete env.SOUND_DESIGN_WORKSPACE;
const children = [];
const RATE = 48000;

function kit(...requests) {
  const out = cp.execFileSync(python, ['-X', 'utf8', process.env.SOUND_DESIGN_KIT_CLI || path.join(root, '..', 'SoundDesignKit', 'cli.py')],
    {env, input:requests.map(r => JSON.stringify(r)).join('\n') + '\n', encoding:'utf8', windowsHide:true});
  return out.trim().split('\n').map(line => JSON.parse(line));
}
function ok(reply) { assert.equal(reply.ok, true, JSON.stringify(reply)); return reply.result; }
async function until(check, label) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await sleep(50); }
  throw Error(label);
}
async function freePort() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}
// Drag through fractions of the plot area: [time 0..1, level 0..1].
async function draw(page, canvas, points) {
  const box = await canvas.boundingBox();
  const at = ([t, level]) => [box.x + 46 + t * (box.width - 60), box.y + 14 + (1 - level) * (box.height - 42)];
  await page.mouse.move(...at(points[0]));
  await page.mouse.down();
  for (let i = 1; i < points.length; i++) await page.mouse.move(...at(points[i]), {steps:12});
  await page.mouse.up();
}
function levelAt(curve, frame) {
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i-1], b = curve[i];
    if (frame >= a.frame && frame <= b.frame) return a.level + (b.level - a.level) * (frame - a.frame) / (b.frame - a.frame);
  }
  return 0;
}

let browser;
async function run() {
  const port = await freePort(), base = 'http://127.0.0.1:' + port;
  const curve = [{frame:0, level:0}, {frame:480, level:1}, {frame:24000, level:0}];
  ok(kit({op:'project.create', args:{name:'锁梁弹开', brief:'旧挂锁打开时锁梁弹起', sample_rate:RATE, duration_frames:RATE,
    design:{target:curve, layers:[], stage:'awaiting_designer', request:'请画出弹开的起落，尾巴要不要拖长由你定'}}})[0]);

  const setup = "import settings;settings.PORT=" + port + ";settings.ADDRESS='127.0.0.1:" + port +
    "';settings.URL='http://'+settings.ADDRESS;import bridge;bridge.main()";
  const server = cp.spawn(python, ['-c', setup], {cwd:root, env, windowsHide:true});
  children.push(server);
  server.stderr.on('data', data => process.stderr.write(data));
  const session = path.join(scratch, 'VenusSound', 'EngineWeb', 'session.json');
  await until(() => fs.existsSync(session) || server.exitCode !== null, 'Bridge did not start');
  const token = JSON.parse(fs.readFileSync(session)).token;
  browser = await chromium.launch(process.env.EDGE_EXE ? {executablePath:process.env.EDGE_EXE} : {});
  const page = await browser.newPage({viewport:{width:1440, height:900}});
  const problems = [];
  page.on('pageerror', error => problems.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error' && message.location().url !== base + '/favicon.ico')
      problems.push(message.text() + ' ' + message.location().url);
  });
  await page.goto(base + '/panel/#' + token);
  await page.locator('#tool-nav-list [data-tool="sound-design"]').click();
  const ui = page.frameLocator('iframe[title="声音设计草图"]');
  const canvas = ui.locator('#canvas');

  // The agent's request is listed first and marked for the designer.
  const item = ui.locator('#list button', {hasText:'锁梁弹开'});
  await item.waitFor();
  assert.equal(await item.locator('.badge').textContent(), '等你绘制');
  await item.click();
  await ui.getByText('AI 的请求：请画出弹开的起落，尾巴要不要拖长由你定').waitFor();
  assert.equal(await ui.locator('#name').isDisabled(), true);

  // Redraw the whole sound: quick rise to the top at 15%, long fall to silence at 90%.
  await ui.getByRole('button', {name:'清空这条'}).click();
  await draw(page, canvas, [[.05, 0], [.15, 1], [.5, .45], [.9, 0]]);
  await ui.locator('#skill').fill('弹开要脆，尾巴带一点金属余音');
  await ui.getByRole('button', {name:'＋ 分层'}).click();
  await ui.locator('#layer-role').fill('金属弹簧声');
  assert.equal(await ui.locator('#chips [aria-selected="true"] .name').textContent(), '金属弹簧声');
  await draw(page, canvas, [[.1, 0], [.14, .8], [.35, 0]]);
  await page.screenshot({path:path.join(shots, '1-drawn.png')});
  await ui.getByRole('button', {name:'确认交给 AI'}).click();
  await ui.getByText(/已确认。AI 现在可以按这份草图选样/).waitFor();

  const [read, wait] = kit({op:'project.read', args:{name:'锁梁弹开'}}, {op:'project.await_design', args:{name:'锁梁弹开', timeout_seconds:0}});
  const saved = ok(read);
  assert.equal(saved.design.stage, 'confirmed');
  assert.equal(saved.note, '设计师确认绘制');
  assert.equal(saved.design.skill, '弹开要脆，尾巴带一点金属余音');
  assert.equal(saved.design.request, '请画出弹开的起落，尾巴要不要拖长由你定');
  const target = saved.design.target;
  assert.ok(target.length >= 3 && target.length <= 40, 'drawn line is reduced to a few points: ' + target.length);
  assert.ok(Math.abs(levelAt(target, .15 * RATE) - 1) < .06, 'peak where it was drawn');
  assert.ok(Math.abs(levelAt(target, .5 * RATE) - .45) < .06, 'mid level where it was drawn');
  assert.ok(target[0].frame > .03 * RATE && target.at(-1).frame < .93 * RATE, 'silent outside the drawn range');
  assert.equal(saved.design.layers.length, 1);
  assert.equal(saved.design.layers[0].role, '金属弹簧声');
  assert.ok(Math.abs(levelAt(saved.design.layers[0].target, .14 * RATE) - .8) < .06);
  assert.equal(ok(wait).confirmed, true);
  assert.equal(await item.locator('.badge').textContent(), '已确认');

  // Undo removes the stroke, and an undrawn curve cannot be handed over.
  await ui.getByRole('button', {name:'新建草图'}).click();
  await ui.locator('#name').fill('木门关上');
  await ui.locator('#brief').fill('厚木门关上，门框有一点共鸣');
  await ui.locator('#seconds').fill('0.5');
  await ui.locator('#seconds').dispatchEvent('change');
  await draw(page, canvas, [[.02, 0], [.06, 1], [.8, 0]]);
  await ui.getByRole('button', {name:'撤销'}).click();
  await ui.getByRole('button', {name:'保存草稿'}).click();
  await ui.getByText('「整体」还没有画。').waitFor();
  await draw(page, canvas, [[.02, 0], [.06, 1], [.8, 0]]);
  // Point mode: add one point, then remove it again with a double click.
  await ui.getByRole('button', {name:'调点'}).click();
  const box = await canvas.boundingBox();
  const spot = [box.x + 46 + .9 * (box.width - 60), box.y + 14 + .5 * (box.height - 42)];
  await page.mouse.click(...spot);
  await page.mouse.dblclick(...spot);
  await ui.getByRole('button', {name:'保存草稿'}).click();
  await ui.getByText(/草稿已保存（第 1 版）/).waitFor();
  await page.screenshot({path:path.join(shots, '2-new-draft.png')});
  const door = ok(kit({op:'project.read', args:{name:'木门关上'}})[0]);
  assert.deepEqual([door.design.stage, door.duration_frames, door.sample_rate, door.brief], ['awaiting_designer', .5 * RATE, RATE, '厚木门关上，门框有一点共鸣']);
  assert.ok(door.design.target.at(-1).frame <= .82 * .5 * RATE, 'the added point was removed again');
  assert.ok(Math.abs(levelAt(door.design.target, .06 * .5 * RATE) - 1) < .06);
  assert.equal(await ui.locator('#list button', {hasText:'木门关上'}).locator('.badge').textContent(), '等你绘制');

  // The pen replaces only the time range it passes; the rest of the line stays.
  await ui.getByRole('button', {name:'画笔'}).click();
  await draw(page, canvas, [[.3, .2], [.5, .6]]);
  await ui.getByRole('button', {name:'保存草稿'}).click();
  await ui.getByText(/草稿已保存（第 2 版）/).waitFor();
  const patched = ok(kit({op:'project.read', args:{name:'木门关上'}})[0]).design.target;
  assert.ok(Math.abs(levelAt(patched, .4 * .5 * RATE) - .4) < .06, 'redrawn section');
  assert.ok(Math.abs(levelAt(patched, .06 * .5 * RATE) - 1) < .06, 'peak before the redrawn section is kept');
  assert.ok(Math.abs(levelAt(patched, .7 * .5 * RATE) - levelAt(door.design.target, .7 * .5 * RATE)) < .02, 'tail after it is kept');

  // A newer revision saved elsewhere is reported and never overwritten.
  await draw(page, canvas, [[.55, .5], [.7, .1]]);
  ok(kit({op:'design.submit', args:{name:'木门关上', base_revision:2, brief:door.brief, duration_frames:door.duration_frames,
    design:{target:door.design.target, layers:[]}, confirm:false}})[0]);
  await ui.getByText(/这份草图有了更新的版本（第 3 版）/).waitFor({timeout:12000});
  await ui.getByRole('button', {name:'保存草稿'}).click();
  await ui.getByText(/AI 或另一个窗口已经保存了更新的版本/).waitFor();
  const kept = ok(kit({op:'project.read', args:{name:'木门关上'}})[0]);
  assert.equal(kept.revision, 3);
  assert.deepEqual(kept.design.target, door.design.target);

  // The Nuendo panel reaches the same page through a one-time ticket and the shared workspace frame.
  const ticket = await page.evaluate(token => new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://' + location.host + '/control');
    let welcomed = false;
    socket.onopen = () => socket.send(JSON.stringify({token}));
    socket.onmessage = event => {
      const reply = JSON.parse(event.data);
      if (!welcomed) { welcomed = true; socket.send(JSON.stringify({action:'clipPanelTicket'})); }
      else { socket.close(); resolve(reply.result); }
    };
    socket.onerror = () => reject(Error('ticket socket failed'));
  }), token);
  const host = await browser.newPage({viewport:{width:900, height:700}});
  host.on('pageerror', error => problems.push(String(error)));
  const panelFile = path.join(scratch,'ski-panel.html');
  fs.writeFileSync(panelFile,'<iframe id="workspace" style="width:100%;height:96vh" src="' +
    base + '/ski/workspace.html#' + encodeURIComponent(ticket) + '"></iframe>');
  await host.goto(require('node:url').pathToFileURL(panelFile).href);
  await host.evaluate(origin => document.querySelector('iframe').contentWindow.postMessage({showTool:'sound-design'},origin),base);
  const workspace = host.frameLocator('#workspace');
  const embedded = workspace.frameLocator('#sound-design');
  await embedded.locator('#list button', {hasText:'锁梁弹开'}).click();
  await embedded.getByText('AI 的请求：请画出弹开的起落，尾巴要不要拖长由你定').waitFor();
  assert.equal(await embedded.locator('#stage').textContent(), '已确认');
  assert.equal(await workspace.locator('#prolayer').count(), 0);
  await host.screenshot({path:path.join(shots, '4-nuendo-panel-frame.png')});
  await host.close();

  // Layers differ by line style as well as colour, the chips show the same style, and the selected line is the heavy one.
  const at = pairs => pairs.map(([ms, level]) => ({frame:ms * RATE / 1000, level}));
  ok(kit({op:'project.create', args:{name:'火焰掠过', brief:'一个火焰飞掠的声音', sample_rate:RATE, duration_frames:RATE, design:{
    target:at([[30, 0], [110, .06], [185, .2], [300, .47], [435, .91], [485, 1], [525, 1], [612, .76], [697, .42], [760, .27], [862, .12], [1000, 0]]),
    layers:[
      {id:'air', role:'空气逼近', target:at([[0, 0], [80, .04], [300, .45], [430, .85], [480, .92], [620, .53], [720, .17], [850, 0]])},
      {id:'hit', role:'掠过冲击', target:at([[425, 0], [450, .15], [478, 1], [512, .88], [575, .45], [680, 0]])},
      {id:'tail', role:'火焰拖尾', target:at([[460, 0], [500, .45], [555, 1], [630, .85], [820, .28], [1000, 0]])}]}}})[0]);
  // The strokes kept on screen after the conflict are unsaved, so leaving asks first.
  page.once('dialog', dialog => dialog.accept());
  await ui.locator('#list button', {hasText:'火焰掠过'}).click({timeout:12000});
  await ui.locator('#chips button', {hasText:'火焰拖尾'}).waitFor();
  const samples = () => ui.locator('#chips button').evaluateAll(chips => chips.map(chip => {
    const line = chip.querySelector('.sample line');
    return [chip.querySelector('.name').textContent, line.getAttribute('stroke-dasharray') || 'solid', line.getAttribute('stroke-width')];
  }));
  let styles = await samples();
  assert.deepEqual(styles.map(style => style[0]), ['整体', '空气逼近', '掠过冲击', '火焰拖尾']);
  assert.equal(styles[0][1], 'solid');
  assert.equal(new Set(styles.map(style => style[1])).size, 4, 'every curve has its own line style');
  assert.deepEqual(styles.map(style => style[2]), ['3.5', '2', '2', '2']);
  await page.screenshot({path:path.join(shots, '5-layer-lines-whole.png')});
  await ui.locator('#chips button', {hasText:'火焰拖尾'}).click();
  styles = await samples();
  assert.deepEqual(styles.map(style => style[2]), ['2', '2', '2', '3.5']);
  await page.screenshot({path:path.join(shots, '6-layer-lines-layer.png')});

  // Layers the agent proposed under a confirmed sketch are marked, and so is a layer whose recording did not come through the selection.
  const crypto = require('node:crypto');
  const sound = path.join(scratch, 'source-tone.wav');
  const fixtureFrames = 4800;
  const wave = Buffer.alloc(44 + 2 * fixtureFrames);
  wave.write('RIFF', 0); wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22); wave.writeUInt32LE(RATE, 24); wave.writeUInt32LE(2 * RATE, 28);
  wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
  wave.write('data', 36); wave.writeUInt32LE(2 * fixtureFrames, 40);
  for (let i = 0; i < fixtureFrames; i++) wave.writeInt16LE(Math.round(8192 * Math.sin(440 * 2 * Math.PI * i / RATE)), 44 + 2 * i);
  fs.writeFileSync(sound, wave);
  ok(kit({op:'design.submit', args:{name:'风声掠过', base_revision:0, brief:'一阵风从左到右掠过', duration_frames:RATE, confirm:true,
    design:{target:at([[30, 0], [300, .47], [480, 1], [530, 1], [700, .42], [1000, 0]]), layers:[]}}})[0]);
  ok(kit({op:'design.propose_layers', args:{name:'风声掠过', base_revision:1, layers:[
    {id:'air', role:'空气逼近', target:at([[30, 0], [300, .4], [480, .7], [700, .2], [850, 0]])},
    {id:'hit', role:'掠过冲击', target:at([[430, 0], [480, .6], [560, .3], [680, 0]])}]}})[0]);
  const exceeded = kit({op:'design.propose_layers', args:{name:'风声掠过', base_revision:2, layers:[
    {id:'tail', role:'尾音', target:at([[460, 0], [555, 1], [1000, 0]])}]}})[0];
  assert.equal(exceeded.error.code, 'layers_exceed_whole');
  ok(kit({op:'project.edit', args:{name:'风声掠过', base_revision:2, accept_unverified:{air:'设计师指定用这条录音'},
    upsert_layers:[{id:'air', at_frame:0, ops:[], source:{path:sound, start_frame:0, end_frame:4800,
      sha256:crypto.createHash('sha256').update(fs.readFileSync(sound)).digest('hex')}}]}})[0]);
  page.once('dialog', dialog => dialog.accept());
  await ui.locator('#list button', {hasText:'风声掠过'}).click({timeout:12000});
  await ui.locator('#list button[data-project="风声掠过"][aria-current="true"]').waitFor();
  await ui.locator('#chips button', {hasText:'掠过冲击'}).waitFor();
  assert.equal(await ui.locator('#stage').textContent(), '已确认');
  const marks = () => ui.locator('#chips button').evaluateAll(chips => chips.map(chip =>
    [chip.querySelector('.name').textContent, ...[...chip.querySelectorAll('.placed')].map(mark => mark.textContent)]));
  assert.deepEqual(await marks(), [['整体'], ['空气逼近', 'AI 提议', '未经选样'], ['掠过冲击', 'AI 提议']]);
  await ui.locator('#chips button', {hasText:'空气逼近'}).click();
  assert.equal(await ui.locator('#layer-check').textContent(), '这一层的素材不是经工具选样得到的。AI 说明的理由：设计师指定用这条录音');
  await page.screenshot({path:path.join(shots, '7-proposed-and-unverified.png')});
  // Redrawing a proposed layer makes it the designer's own.
  await ui.locator('#chips button', {hasText:'掠过冲击'}).click();
  assert.equal(await ui.locator('#layer-check').isHidden(), true);
  await draw(page, canvas, [[.45, .1], [.5, .5], [.6, .1]]);
  assert.deepEqual(await marks(), [['整体'], ['空气逼近', 'AI 提议', '未经选样'], ['掠过冲击']]);
  await ui.getByRole('button', {name:'确认交给 AI'}).click();
  await ui.getByText(/已确认。AI 现在可以按这份草图选样/).waitFor();
  const adopted = ok(kit({op:'project.read', args:{name:'风声掠过'}})[0]);
  assert.deepEqual(adopted.design.layers.map(layer => [layer.id, layer.author || 'designer']), [['air', 'agent'], ['hit', 'designer']]);
  assert.equal(adopted.checks.air.accepted, '设计师指定用这条录音');
  assert.deepEqual(await marks(), [['整体'], ['空气逼近', 'AI 提议', '未经选样'], ['掠过冲击']]);

  // One recording placed for the whole sound shows its mark on the whole curve.
  ok(kit({op:'design.submit', args:{name:'铁闸落下', base_revision:0, brief:'厚铁闸落下', duration_frames:RATE, confirm:true,
    design:{target:at([[0, 0], [20, 1], [120, .4], [900, 0]]), layers:[]}}})[0]);
  ok(kit({op:'project.edit', args:{name:'铁闸落下', base_revision:1, accept_unverified:{whole:'库里最接近的一条'},
    upsert_layers:[{id:'whole', at_frame:0, ops:[], source:{path:sound, start_frame:0, end_frame:4800,
      sha256:crypto.createHash('sha256').update(fs.readFileSync(sound)).digest('hex')}}]}})[0]);
  await ui.locator('#list button', {hasText:'铁闸落下'}).click({timeout:12000});
  await ui.locator('#list button[data-project="铁闸落下"][aria-current="true"]').waitFor();
  await ui.locator('#chips .unverified').waitFor();
  assert.deepEqual(await marks(), [['整体', '未经选样']]);
  assert.equal(await ui.locator('#layer-check').textContent(), '整个声音的素材不是经工具选样得到的。AI 说明的理由：库里最接近的一条');
  await page.screenshot({path:path.join(shots, '8-whole-sound-placed.png')});

  // Narrow panel width, as in a docked Nuendo panel.
  await page.setViewportSize({width:620, height:760});
  await page.screenshot({path:path.join(shots, '3-narrow.png')});
  assert.deepEqual(problems, []);
  console.log('sound design page ok; screenshots in ' + shots);
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  for (const proc of children) proc.kill();
  await sleep(300);
  if (!process.env.SOUND_DESIGN_SHOTS) fs.rmSync(scratch, {recursive:true, force:true});
});
