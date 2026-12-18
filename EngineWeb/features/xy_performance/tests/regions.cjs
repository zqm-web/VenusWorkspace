'use strict';
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const {setTimeout: sleep} = require('node:timers/promises');

module.exports = async function ({ui, page, pad, scratch, until, replies, capture, pid, start, python}) {
  const ready = () => until(async () => await pad.getAttribute('aria-disabled') === 'false', 'Prepare failed');
  const synced = () => until(async () => (await ui.locator('#binding-status').textContent()).includes('已实时生效'), 'Settings sync failed');

  async function setSlot(target, axis, min, max) {
    let row = ui.locator(`.binding-row[data-target="${target}"]`);
    if (await row.count() === 0) {
      await ui.locator('#add-target').selectOption(target);
      await row.waitFor({state: 'visible'});
    }
    await row.locator('select.slot-axis').selectOption(axis);
    const inputs = row.locator('input[type="number"]');
    await inputs.nth(0).fill(String(min));
    if (axis !== 'fixed' && axis !== 'off') {
      await inputs.nth(1).fill(String(max));
    }
    await synced();
  }

  await ui.locator('#import-audio').click();
  await ui.getByText('two-tones.wav', {exact: true}).waitFor();
  const wave = ui.locator('#waveform');
  await wave.scrollIntoViewIfNeeded();
  const w = await wave.boundingBox();
  await page.mouse.move(w.x + 0.08 * w.width, w.y + w.height / 2);
  await page.mouse.down();
  await page.mouse.move(w.x + 0.36 * w.width, w.y + w.height / 2);
  await page.mouse.up();
  await ui.locator('#add-region').click();
  await ui.locator('#regions').getByText('R1', {exact: true}).waitFor();

  await ui.locator('#region-start').fill('1.12');
  await ui.locator('#region-end').fill('1.68');
  await ui.locator('#add-region').click();
  await ui.locator('#regions').getByText('R2', {exact: true}).waitFor();

  await ui.locator('#release-ms').fill('1200');
  await synced();
  await ui.locator('#mode').selectOption('single');
  await ready();

  const wav = path.join(scratch, 'regions.wav'), gate = wav + '.ready';
  const proc = start(capture, ['--pid', String(pid), '--out', wav, '--seconds', '14', '--capture-ready-gate', gate]);
  const done = new Promise(resolve => proc.once('exit', resolve));
  await until(() => fs.existsSync(gate), 'Capture not ready');
  const origin = fs.statSync(gate).mtimeMs;
  const now = () => (Date.now() - origin) / 1000;
  const marks = {taps: []};

  for (let i = 0; i < 4; i++) {
    await pad.scrollIntoViewIfNeeded();
    const b = await pad.boundingBox();
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.03);
    const at = now();
    await page.mouse.down();
    await sleep(50);
    await page.mouse.up();
    await until(() => replies.filter(r => r.command.op === 'begin' && r.reply.result?.active).length === i + 1, 'No one-shot response');
    const r = replies.filter(r => r.command.op === 'begin').at(-1).reply.result;
    if (i) assert.notEqual(r.region, marks.taps.at(-1).region);
    marks.taps.push({at, region: r.region, speed: r.speed});
    const head = ui.locator('#playhead');
    await head.waitFor({state: 'visible'});
    const first = await head.evaluate(el => parseFloat(el.style.left));
    await sleep(100);
    const next = await head.evaluate(el => el.hidden ? -1 : parseFloat(el.style.left));
    const [min, max] = r.region === 0 ? [7.9, 36.1] : [55.9, 84.1];
    assert.ok(first >= min && next > first && next <= max, 'Released one-shot cursor left the chosen region');
    await head.waitFor({state: 'hidden', timeout: 1800});
    await sleep(250);
  }

  await ui.locator('#mode').selectOption('loop');
  await ready();
  await ui.locator('[data-scope="base"]').click();
  for (const [target, axis, min, max] of [['speed', 'x', 0.75, 1.333], ['cutoff', 'x', 400, 16000], ['gain', 'y', -24, 0]]) {
    await setSlot(target, axis, min, max);
  }

  await pad.scrollIntoViewIfNeeded();
  const b = await pad.boundingBox();
  const move = (x, y) => page.mouse.move(b.x + b.width * x, b.y + b.height * (1 - y));
  await move(0.04, 0.94); marks.loud = now(); await page.mouse.down(); await sleep(850);
  marks.quiet = now(); await move(0.04, 0.08); await sleep(850);
  marks.open = now(); await move(0.96, 0.08); await sleep(850);
  marks.end = now(); await page.mouse.up();

  const notes = replies.filter(r => r.command.op === 'begin');
  marks.region = notes.at(-1).reply.result.region;
  marks.mapping = replies.filter(r => ['begin', 'move'].includes(r.command.op)).slice(-3)
    .map(r => ({op: r.command.op, x: r.command.args.x, y: r.command.args.y, ...r.reply.result}));
  fs.writeFileSync(path.join(scratch, 'regions.json'), JSON.stringify(marks, null, 2));
  console.log('XY samples', marks.mapping);

  const out = process.env.XY_SCREENSHOTS;
  if (out) {
    fs.mkdirSync(out, {recursive: true});
    const frame = page.frames().find(f => f.url().includes('/xy/'));
    const shot = await page.context().newPage();
    await shot.goto(frame.url());
    await shot.locator('#source-name').waitFor();
    for (const [width, height, name] of [[1220, 860, 'wide'], [420, 860, 'narrow']]) {
      await shot.setViewportSize({width, height});
      await shot.screenshot({path: path.join(out, 'xy-' + name + '.png'), fullPage: true});
    }
    await shot.close();
  }

  assert.equal(await done, 0);
  const result = cp.spawnSync(python, [path.join(__dirname, 'region_audio.py'), 'verify', wav, JSON.stringify(marks)], {stdio: 'inherit'});
  assert.equal(result.status, 0);
};
