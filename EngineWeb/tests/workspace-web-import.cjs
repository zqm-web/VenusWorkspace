const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const {start,stop,isolatedEnvironment} = require('./workspace-mods.cjs');
const {assertCenteredDialog} = require('./workspace-dialog-layout.cjs');

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'venus-web-import-'));
  const source = path.join(temp, 'sample'), state = path.join(temp, 'profile');
  await fs.mkdir(source);
  await fs.mkdir(state);
  const files = {
    'mod.json': JSON.stringify({id:'example-web',name:'测试 Web 工具',entry:'index.html'}),
    'index.html':'<!doctype html><link rel="stylesheet" href="view.css"><h1>等待启动</h1><script src="view.js"></script>',
    'view.js':"document.querySelector('h1').textContent = 'Web Mod 已运行';",
    'view.css':'h1 {color: rgb(12, 34, 56)}',
  };
  for (const [name,data] of Object.entries(files)) await fs.writeFile(path.join(source,name), data);
  const env = await isolatedEnvironment(state);
  let app, browser;
  try {
    app = await start(state,env);
    browser = await chromium.launch({executablePath:process.env.EDGE_EXE});
    const page = await browser.newPage();
    const settings = () => page.getByRole('button',{name:'设置',exact:true}).click();
    const complete = () => page.getByRole('button',{name:'完成',exact:true}).click();
    const row = page.locator('#mod-catalog [data-id="example-web"]');
    const toggle = label => row.getByRole('button',{name:label+' 测试 Web 工具'});
    const openTool = async () => {
      await page.locator('#tool-search').fill('测试 Web 工具');
      await page.locator('#workspace-tree [data-id="example-web"]').click();
      const frame = page.locator('#workspace-view iframe[data-id="example-web"]');
      const heading = frame.contentFrame().getByRole('heading',{name:'Web Mod 已运行'});
      await heading.waitFor();
      assert.equal(await frame.getAttribute('sandbox'),'allow-scripts');
      assert.equal(await heading.evaluate(e => getComputedStyle(e).color),'rgb(12, 34, 56)');
      assert.equal(await heading.evaluate(() => typeof window.venusPanelBridge),'undefined');
      return frame;
    };
    const post = (route, data) => fetch(app.url + route, {
      method:'POST', headers:{'Content-Type':'application/json','Origin':app.url}, body:JSON.stringify(data),
    });
    const bundle = manifest => ({files:[
      {path:'mod.json',base64:Buffer.from(JSON.stringify(manifest)).toString('base64')},
      {path:'index.html',base64:Buffer.from(files['index.html']).toString('base64')},
    ]});
    await page.goto(app.url);
    await settings();
    await page.locator('#web-mod-folder').setInputFiles(source);
    await toggle('启用').waitFor();
    const tools = page.locator('#mod-catalog [data-id="tools"] .ws-disclosure');
    const editing = page.locator('#mod-catalog [data-id="editing"] .ws-disclosure');
    assert.equal(await editing.getAttribute('aria-expanded'),'true');
    assert.equal(await row.evaluate(el => el.closest('li').parentElement.closest('li')
      .querySelector(':scope > .ws-catalog-row').dataset.id),'editing');
    await editing.focus();
    await editing.press('Space');
    await row.waitFor({state:'hidden'});
    assert.equal(await editing.getAttribute('aria-expanded'),'false');
    await page.reload();
    await settings();
    assert.equal(await editing.getAttribute('aria-expanded'),'false');
    await row.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'全部收起',exact:true}).click();
    assert.equal(await tools.getAttribute('aria-expanded'),'false');
    await page.getByRole('button',{name:'全部展开',exact:true}).click();
    await row.waitFor();
    if (process.env.WORKSPACE_UI_SHOTS) await page.screenshot({path:path.join(process.env.WORKSPACE_UI_SHOTS,'mod-tree.png')});
    const getPage = () => fetch(app.url+'/web-mods/example-web/index.html');
    assert.equal((await getPage()).status,404);
    for (const invalid of [{id:'example-web'},{id:'tools'},{id:'other-web',remoteApi:true},{id:'missing-parent',parent:'missing'}]) {
      assert.equal((await post('/api/web-mods/import',bundle({name:'无效',entry:'index.html',...invalid}))).status,400);
    }
    assert.equal((await post('/api/web-mods/remove',{id:'tools'})).status,400);
    await page.locator('#mod-all').check();
    await toggle('启用').waitFor();
    await toggle('启用').click();
    await toggle('停用').waitFor();
    await complete();
    let frame = await openTool();
    const html = await getPage();
    assert.match(html.headers.get('content-security-policy'),/sandbox allow-scripts/);
    await settings();
    await toggle('停用').click();
    await frame.waitFor({state:'detached'});
    await toggle('启用').waitFor();
    assert.equal((await getPage()).status,404);
    await toggle('启用').click();
    await toggle('停用').waitFor();
    await complete();
    await openTool();
    await page.goto('about:blank');
    await stop(app.proc);
    app = await start(state,env);
    await page.goto(app.url);
    frame = await openTool();
    await settings();
    await page.setViewportSize({width:390,height:700});
    await toggle('移除').click();
    const dialog = page.getByRole('dialog',{name:'移除「测试 Web 工具」？'});
    await dialog.waitFor();
    await assertCenteredDialog(dialog);
    if (process.env.WORKSPACE_UI_SHOTS) await page.screenshot({path:path.join(process.env.WORKSPACE_UI_SHOTS,'mod-dialog-narrow.png')});
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await row.waitFor();
    await toggle('移除').click();
    await page.getByRole('button',{name:'确认移除'}).click();
    await row.waitFor({state:'detached'});
    await frame.waitFor({state:'detached'});
    for (const [name,data] of Object.entries(files)) assert.equal(await fs.readFile(path.join(source,name),'utf8'),data);
    await page.locator('#web-mod-folder').setInputFiles(source);
    await toggle('启用').waitFor();
    console.log('PASS folder import, default-off, sandbox, enable, disable, restart, remove, source preservation and re-import');
  } finally {
    if (browser) await browser.close();
    if (app) await stop(app.proc);
    await fs.rm(temp,{recursive:true,force:true});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
