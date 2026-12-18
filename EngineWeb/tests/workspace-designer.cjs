// Use disposable authoring projects and the normal Workspace launcher.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const {start,stop,isolatedEnvironment} = require('./workspace-mods.cjs');
const {openPage,toggle,until,listener} = require('./workspace-lifetime.cjs');

async function tool(page,id,name) {
  await page.locator('#workspace-tabs [data-id="tools"]').click();
  await page.locator('#tool-search').fill(name);
  await page.locator('#workspace-tree button[data-id="'+id+'"]').click();
  return page.frameLocator('#workspace-view iframe[data-id="'+id+'"]').frameLocator('iframe[data-tool="'+id+'"]');
}
function settings(page) { return page.locator('#open-settings').click(); }
async function main() {
  const state=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-designer-'));
  const env=await isolatedEnvironment(state);
  env.SOUND_DESIGN_WORKSPACE=path.join(state,'sketches');
  const makeProject=name=>execFileSync(process.env.PYTHON||'python',['-B','-c',
    "import sys;from server import cli;print(cli('init',sys.argv[1])['path'])",path.join(state,name)],
    {cwd:path.resolve(__dirname,'../../HarkenStudioWeb'),env,encoding:'utf8',windowsHide:true}).trim();
  const firstProject=makeProject('StudioOne'),secondProject=makeProject('StudioTwo');
  const directory=path.join(state,'VenusSound','Workspace','studio');
  await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(path.join(directory,'project.json'),JSON.stringify({project:firstProject}));
  const browser=await chromium.launch({executablePath:process.env.EDGE_EXE});
  const ctx=await browser.newContext({viewport:{width:1400,height:900}});
  let app;
  try {
    app=await start(state,env);
    const url=app.url;
    let page=await ctx.newPage();
    const peer=await ctx.newPage();
    await openPage(page,url);await peer.goto(url);
    await settings(page);await page.locator('#mod-all').check();
    await page.getByRole('button',{name:'停用 声音设计草图',exact:true}).waitFor();
    await page.locator('#close-settings').click();
    await page.locator('#workspace-tabs [data-id="agent"]').click();
    const oldFrame=await page.locator('#workspace-view iframe[data-id="agent"]').elementHandle();
    // Simulate a background window that only receives the final catalog.
    let resume;
    const paused=new Promise(resolve=>{resume=resolve});
    await page.route('**/api/mods',async route=>{await paused;await route.continue()});
    try {
      await peer.evaluate(async()=>{
        for(const installed of [false,true]){
          const reply=await fetch('/api/mods',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({id:'agent',installed})});
          if(!reply.ok)throw Error('Mod change failed');
        }
      });
    } finally {resume()}
    await until(()=>oldFrame.evaluate(el=>!el.isConnected),'retired previous Agent document');
    await page.unroute('**/api/mods');
    const sketchId='sound-design', name='声音设计草图';
    let sketch=await tool(page,sketchId,name);
    await sketch.locator('#new').click();await sketch.locator('#name').fill('Metal');
    await sketch.locator('#brief').fill('spring');
    const canvas=await sketch.locator('#canvas').boundingBox();
    await page.mouse.move(canvas.x+55,canvas.y+50);await page.mouse.down();
    await page.mouse.move(canvas.x+140,canvas.y+25,{steps:10});await page.mouse.up();
    await sketch.locator('#add-layer').click();await sketch.locator('#layer-role').fill('tail');
    const otherSketch=await tool(peer,sketchId,name);
    await otherSketch.getByRole('button',{name:'Metal · 继续本机草稿'}).click();
    await otherSketch.getByText('这份草图正在另一个窗口编辑。').waitFor();
    await otherSketch.locator('#new').click();await otherSketch.locator('#name').fill('Wood');
    await otherSketch.locator('#brief').fill('door');
    await settings(peer);await toggle(peer,sketchId,false);
    await page.locator('#workspace-view iframe[data-id="sound-design"]').waitFor({state:'detached'});
    await toggle(peer,sketchId,true);await peer.locator('#close-settings').click();
    sketch=await tool(page,sketchId,name);
    await sketch.getByRole('button',{name:'Metal · 继续本机草稿'}).click();
    await sketch.getByText('已恢复，可继续绘制。').waitFor();
    assert.equal(await sketch.locator('#brief').inputValue(),'spring');
    assert.equal(await sketch.locator('#layer-role').inputValue(),'tail');
    await sketch.locator('#remove-layer').click();
    await settings(page);await page.locator('#close-settings').click();
    assert.equal(await sketch.locator('#name').inputValue(),'Metal');
    assert.equal(await sketch.locator('#list [data-project]').count(),0);

    const studio=await tool(page,'studio-web','Harken Studio Web');
    const peerStudio=await tool(peer,'studio-web','Harken Studio Web');
    await studio.locator('#project',{hasText:'StudioOne'}).waitFor();
    await peerStudio.locator('#project',{hasText:'StudioOne'}).waitFor();
    await studio.locator('#switchProject').click();
    await studio.locator('#fields input').fill(secondProject);
    await studio.locator('#form .accent').click();
    await peerStudio.locator('#project',{hasText:'StudioTwo'}).waitFor();
    await peerStudio.getByRole('button',{name:'在音频层级中新建'}).click();
    await peerStudio.locator('dialog').getByLabel('名称',{exact:true}).fill('Tail');
    await peerStudio.locator('#form .accent').click();
    await studio.getByText('有未保存修改',{exact:true}).waitFor();
    await peer.close();await page.close();
    await until(()=>app.proc.exitCode!==null,'Workspace exit',16000);
    assert.ok(listener(env.HARKEN_STUDIO_WEB_PORT),'unsaved Studio session retained');
    await until(()=>!listener(env.HARKEN_WORKSPACE_ENGINE_PORT),'sketch engine exit',16000);

    app=await start(state,env,new URL(url).port);
    page=await ctx.newPage();await openPage(page,url);
    const reopened=await tool(page,'studio-web','Harken Studio Web');
    await reopened.getByText('有未保存修改',{exact:true}).waitFor();
    await reopened.locator('[title="Layers/Tail"]').waitFor();
    await reopened.locator('#save').click();await reopened.getByText('已保存',{exact:true}).waitFor();
    sketch=await tool(page,sketchId,name);
    await sketch.getByRole('button',{name:'Metal · 继续本机草稿'}).click();
    await sketch.getByText('已恢复，可继续绘制。').waitFor();
    await sketch.locator('#save').click();await sketch.getByText(/草稿已保存/).waitFor();
    await sketch.getByRole('button',{name:'Wood · 继续本机草稿'}).click();
    await sketch.getByText('已恢复，可继续绘制。').waitFor();
    assert.equal(await sketch.locator('#brief').inputValue(),'door');
    assert.equal(await sketch.getByRole('button',{name:'Metal · 继续本机草稿'}).count(),0);
    await page.close();
    await until(()=>app.proc.exitCode!==null && !listener(env.HARKEN_STUDIO_WEB_PORT) &&
      !listener(env.HARKEN_WORKSPACE_ENGINE_PORT),'saved services exit',18000);
    console.log('PASS two local sketches, curve recovery, explicit submit, Studio cross-window switch/edit and dirty-close/save-exit');
  } finally {
    await browser.close();
    if(app)await stop(app.proc);
    if(path.dirname(state)===path.resolve(os.tmpdir()) && path.basename(state).startsWith('workspace-designer-'))
      await fs.rm(state,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1});
