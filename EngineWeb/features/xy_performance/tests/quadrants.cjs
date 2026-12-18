'use strict';
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');

module.exports = async function ({ui, page, pad, scratch, until, replies, capture, pid, start, python}) {
  const scopes = [
    {scope: 'topLeft', x: 0.25, y: 0.75, speed: 0.75, pan: -0.8},
    {scope: 'topRight', x: 0.75, y: 0.75, speed: 1, pan: 0.8},
    {scope: 'bottomLeft', x: 0.25, y: 0.25, speed: 1.25},
    {scope: 'bottomRight', x: 0.75, y: 0.25, speed: 1.5, highpass: 2200},
  ];
  const commands = op => replies.filter(row => row.command.op === op);
  const scopeButton = name => ui.locator(`[data-scope="${name}"]`);
  const row = name => ui.locator(`.binding-row[data-target="${name}"]`);
  const release = ui.locator('#release-ms');
  const synced = () => until(async () => (await ui.locator('#binding-status').textContent()).includes('已实时生效'), 'Parameter sync did not complete');

  async function removeSlot(target) {
    const r = row(target);
    if (await r.count() > 0) {
      await r.locator('.slot-del').click();
    }
  }

  async function setSlot(target, axis, value, end) {
    let r = row(target);
    if (await r.count() === 0) {
      await ui.locator('#add-target').selectOption(target);
      await r.waitFor({state: 'visible'});
    }
    await r.locator('select.slot-axis').selectOption(axis);
    if (axis !== 'off' && value != null) {
      await r.locator('input[type="number"]').first().fill(String(value));
    }
    if (axis !== 'fixed' && axis !== 'off' && end != null) {
      await r.locator('input[type="number"]').nth(1).fill(String(end));
    }
  }

  await ui.locator('#import-audio').click();
  await ui.getByText('quadrant-tones.wav', {exact: true}).waitFor();

  await scopeButton('base').click();
  await removeSlot('cutoff');
  await synced();

  for (const spec of scopes) {
    await scopeButton(spec.scope).click();
    await setSlot('speed', 'fixed', spec.speed);
    if (spec.scope === 'topLeft') await setSlot('pan', 'x', -1, -0.6);
    if (spec.scope === 'topRight') await setSlot('pan', 'y', 1, 0.6);
    if (spec.highpass) await setSlot('highpass', 'fixed', spec.highpass);
  }
  await release.fill('1200');
  await synced();

  for (const spec of scopes) {
    await scopeButton(spec.scope).click();
    assert.equal(await row('speed').locator('select.slot-axis').inputValue(), 'fixed');
    assert.equal(Number(await row('speed').locator('input[type="number"]').first().inputValue()), spec.speed);
  }

  async function useRelease(ms) {
    await release.fill(String(ms));
    await synced();
  }
  async function moveTo(spec) {
    await pad.scrollIntoViewIfNeeded();
    const b = await pad.boundingBox();
    await page.mouse.move(b.x + spec.x * b.width, b.y + (1 - spec.y) * b.height);
  }

  const wav = path.join(scratch, 'quadrants.wav'), gate = wav + '.ready';
  const proc = start(capture, ['--pid', String(pid), '--out', wav, '--seconds', '19', '--capture-ready-gate', gate]);
  const done = new Promise(resolve => proc.once('exit', resolve));
  await until(() => fs.existsSync(gate), 'WASAPI capture did not start');
  const origin = fs.statSync(gate).mtimeMs;
  const now = () => (Date.now() - origin) / 1000;
  const marks = {scopes: []};
  let firing;

  for (const [index, spec] of scopes.entries()) {
    const op = index ? 'move' : 'begin';
    const count = commands(op).length;
    const at = now();
    await moveTo(spec);
    if (!index) await page.mouse.down();
    await until(() => commands(op).length > count, 'Missing ' + op + ' in ' + spec.scope);
    const reply = commands(op).at(-1).reply;
    assert.ok(reply.result?.active, JSON.stringify({op, spec, reply}));
    const result = reply.result;
    assert.equal(result.speed, spec.speed);
    assert.equal(result.quadrant, spec.scope);
    if (spec.pan != null) assert.ok(Math.abs(result.pan - spec.pan) < 0.002);
    if (!index) firing = result.firing;
    assert.equal(result.firing, firing, 'Crossing the center restarted the sound');
    await sleep(750);
    marks.scopes.push({scope: spec.scope, start: at, end: now(), speed: spec.speed});
  }

  await moveTo(scopes[2]);
  await sleep(730);
  marks.longRelease = now();
  await page.mouse.up();
  await until(() => commands('end').length === 1, 'Release response missing');
  assert.equal(commands('end')[0].reply.result?.releaseMs, 1200);
  await sleep(400);
  const head = ui.locator('#playhead');
  assert.ok(await head.isVisible(), 'Loop cursor vanished during its release');
  await head.waitFor({state: 'hidden', timeout: 1600});
  await sleep(350);

  await useRelease(60);
  await moveTo(scopes[2]);
  await page.mouse.down();
  await sleep(850);
  marks.shortRelease = now();
  await page.mouse.up();
  await until(() => commands('end').length === 2, 'Short release response missing');
  assert.equal(commands('end')[1].reply.result?.releaseMs, 60);
  await sleep(550);

  await useRelease(1200);
  await moveTo(scopes[1]);
  await page.mouse.down();
  await sleep(750);
  await page.mouse.up();
  await sleep(230);
  await moveTo(scopes[0]);
  await page.mouse.down();
  await sleep(390);
  marks.cancel = now();
  await page.locator('#tool-nav-list .tw-item[data-tool="distribute"]').press('Enter');
  await page.mouse.up();
  await sleep(600);
  assert.equal(commands('begin').length, 4);
  assert.equal(new Set(commands('begin').map(r => r.reply.result.firing)).size, 4);
  assert.ok(commands('cancel').length);
  fs.writeFileSync(path.join(scratch, 'quadrants.json'), JSON.stringify(marks, null, 2));

  // Verify backend disk preset persistence across reload
  await page.reload();
  await page.locator('#tool-nav-list .tw-item[data-tool="xy-performance"]').click();
  await ui.locator('#connect').click();
  await until(async () => await pad.getAttribute('aria-disabled') === 'false', 'Reload did not restore the pad');
  await scopeButton('topRight').click();
  assert.equal(await row('pan').locator('select.slot-axis').inputValue(), 'y');
  assert.equal(Number(await row('pan').locator('input[type="number"]').nth(1).inputValue()), 0.6);
  assert.equal(Number(await release.inputValue()), 1200);

  // Verify 8-target budget guard
  await scopeButton('base').click();
  const extras = {width: 0.6, lowpassQ: 1, highpassQ: 1, lowShelfGain: -4, highShelfGain: -4};
  const releaseLimit = await pad.evaluate(async () => (await window.VenusHarken.xyPerformance('status')).nativeReleaseMs);
  await useRelease(releaseLimit);
  for (const [target, value] of Object.entries(extras)) {
    await setSlot(target, 'fixed', value);
  }
  await synced();
  assert.match(await ui.locator('#target-count').textContent(), /8\s*\/\s*8/);

  await release.fill(String(releaseLimit + 1));
  assert.match(await ui.locator('#target-count').textContent(), /9\s*\/\s*8/);
  assert.ok(await ui.locator('#target-limit-message').isVisible());
  const applied = await pad.evaluate(() => window.VenusHarken.xyPerformance('status'));
  assert.equal(applied.releaseMs, releaseLimit);

  for (const target of Object.keys(extras)) await removeSlot(target);
  await useRelease(1200);
  assert.ok(await ui.locator('#target-limit-message').isHidden());

  // Verify reset-preset restores clean default
  await ui.locator('#reset-preset').click();
  await until(async () => Number(await release.inputValue()) === 18, 'Default release was not restored');
  await scopeButton('topRight').click();
  assert.equal(await row('pan').count(), 0);
  await scopeButton('base').click();
  assert.equal(await row('speed').locator('select.slot-axis').inputValue(), 'x');
  assert.equal(await row('cutoff').locator('select.slot-axis').inputValue(), 'y');

  assert.equal(await done, 0);
  cp.execFileSync(python, [path.join(__dirname, 'quadrant_audio.py'), 'verify', wav, JSON.stringify(marks)], {stdio: 'inherit'});
};
