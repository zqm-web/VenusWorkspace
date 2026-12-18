'use strict';
const assert = require('node:assert/strict');
const {fakeHost} = require('../../VenusSKI/tests/node_align_model_test.cjs');

async function exercisePrivateControls(page, url, open) {
  const offline = /未连接 Nuendo/;
  const alignment = await open('sfx-align');
  await alignment.locator('#tc2-align-preview').click();
  await alignment.locator('#tc2-align-count').filter({hasText:offline}).waitFor();
  await alignment.locator('#tc2-align-exec').click();
  await alignment.locator('#tc2-align-status').filter({hasText:offline}).waitFor();

  const distribution = await open('distribute');
  const previews = new Set();
  for (const choice of await distribution.locator('label[data-curve]').all()) {
    await choice.click();
    const dots = await distribution.locator('.tv-dist-dot').evaluateAll(items => items.map(item => item.style.left));
    assert.equal(dots.length, 7);
    assert.equal(dots[0], '0%');
    assert.equal(dots.at(-1), '100%');
    previews.add(dots.join(','));
  }
  assert.equal(previews.size, 6);
  await distribution.locator('#tc2-dist-exec').click();
  await distribution.locator('#tc2-dist-status').filter({hasText:offline}).waitFor();

  for (const id of ['sheet-naming']) {
    const view = await open(id);
    const link = view.locator('#marker-naming-url');
    const header = view.locator('.tool-view.on #marker-naming-settings > summary');
    await header.waitFor();
    await header.evaluate(() => document.readyState === 'complete' ? null :
      new Promise(resolve => window.addEventListener('load', resolve, {once:true})));
    if (!await header.evaluate(item => item.parentElement.open)) await header.click();
    await link.fill('https://fixture.feishu.cn/sheets/probe');
    const appSettings = view.locator('#marker-naming-settings details summary');
    if (!await appSettings.evaluate(item => item.parentElement.open)) await appSettings.click();
    await view.locator('#marker-naming-app').fill('cli_preview');
    await view.locator('#marker-naming-connect').click();
    await view.locator('#marker-naming-status').filter({hasText:/sheet 参数/}).waitFor();
    await link.fill('https://fixture.feishu.cn/sheets/probe?sheet=abcd');
    await view.locator('#marker-naming-connect').click();
    await view.locator('#marker-naming-status').filter({hasText:offline}).waitFor();
  }
  await (await open('skill-clock')).locator('[data-clock="state"]').filter({hasText:offline}).waitFor();
  const commands = await open('nuendo-commands');
  assert.equal(await commands.locator('.qe-btn').getAttribute('aria-disabled'), 'true');
  assert.match(await commands.locator('#qe-cap').innerText(), /尚未选择/);

  // Exercise the production iframe routes with synthetic IPC replies. No native service is started.
  const fixture = await page.context().newPage();
  const errors = [];
  fixture.on('pageerror', error => errors.push(error.message));
  try {
    const reference = fakeHost(), moves = [];
    const events = ['fixture-charge', 'fixture-hit', 'fixture-tail'].map((name, index) =>
      ({name, index, clipPtr:'clip' + index, position:index * 48000, length:48000, selected:true}));
    await fixture.exposeFunction('fixtureRpc', (id, capability, params) => {
      if (id === 'event-node-align') return reference.rpc(capability, params);
      if (capability === 'Project Snapshot') return {success:true, sampleRate:48000, tracks:[{name:'FX', index:0, type:'audio', events}]};
      if (capability === 'Get Play State') return {success:true, position:2};
      if (capability === 'Execute Command') moves.push([id, params.command]);
      return {success:true};
    });
    await fixture.route('**/js/core.js', async route => {
      const response = await route.fetch();
      const body = await response.text() +
        "\nif (location.pathname.startsWith('/mod/')) callIPC = (cap, args = {}) => fixtureRpc(location.pathname.split('/').pop(), cap, args);";
      await route.fulfill({response, body});
    });
    await fixture.goto(url);
    async function tool(id, name) {
      await fixture.locator('#workspace-tabs [data-id="tools"]').click();
      await fixture.locator('#tool-search').fill(name);
      await fixture.locator('#workspace-tree .tw-item[data-id="' + id + '"]').click();
      return fixture.frameLocator('#workspace-view iframe[data-id="' + id + '"]');
    }
    const node = await tool('event-node-align','Event 节点对齐');
    await node.locator('#node-align-remember').click();
    await node.getByText(/参考已记录/).waitFor();
    await node.getByRole('radio',{name:'吸附峰值',exact:true}).check();
    const point = await node.locator('#node-align-point').inputValue();
    assert.ok(point);
    const combo = await tool('sfx-align', '音效组合对齐');
    await combo.locator('#tc2-align-preview').click();
    await combo.getByText(/蓄力 1 个 · 命中 1 个/).waitFor();
    await combo.locator('#tc2-align-exec').click();
    await combo.getByText(/✓ 完成/).waitFor();
    const curve = await tool('distribute', '缓动分布');
    await curve.locator('#tc2-dist-exec').click();
    await curve.getByText(/✓ 完成/).waitFor();
    assert.deepEqual(moves,[['sfx-align','Move End to Cursor'],['sfx-align','Move to Cursor'],['distribute','Move to Cursor']]);
    await tool('event-node-align','Event 节点对齐');
    assert.equal(await node.locator('#node-align-point').inputValue(),point);
    reference.selected = [2,3];
    await node.locator('#node-align-align').click();
    await node.getByText(/2 个 Event/).last().waitFor();
    assert.equal(reference.moves.length,2);
    await fixture.locator('#hd-log').click();
    const log = await fixture.locator('#sb-list').innerText();
    assert.match(log,/音效对齐/);
    assert.match(log,/缓动分布/);
    assert.deepEqual(errors,[]);
  } finally {
    await fixture.close();
  }
}

module.exports = {exercisePrivateControls};
