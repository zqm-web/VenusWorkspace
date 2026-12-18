const { spawn } = require('node:child_process');
const path = require('node:path');
const { once } = require('node:events');
const readline = require('node:readline');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

(async () => {
  const host = spawn(process.env.PYTHON || 'python', ['-B', path.join(__dirname, 'review_host.py')], {stdio: ['pipe','pipe','inherit']});
  const lines = readline.createInterface({input:host.stdout});
  const exit = once(host,'exit');
  let browser;
  try {
    const [line] = await once(lines,'line');
    const {url,alternate,demo} = JSON.parse(line);
    lines.on('line', line => console.log(line));
    browser=await chromium.launch({headless:true, executablePath:process.env.EDGE_EXE});
    const page=await browser.newPage({viewport:{width:1200,height:750}});
    const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    await page.goto(url);
    await page.locator('#tree button[title="Layers/UI"] .arrow').click();
    await page.locator('#tree button[title="Layers/UI/Gameplay_Wheel"]').click();
    await page.getByRole('heading',{name:'Gameplay_Wheel',exact:true}).first().waitFor();
    await page.getByRole('button',{name:'＋ 新建对象',exact:true}).click();
    const dialog=page.locator('dialog');
    await dialog.getByLabel('类型').selectOption('Container');
    await dialog.getByLabel('名称').fill('Saved_From_Web');
    await dialog.getByRole('button',{name:'确定'}).click();
    await page.locator('#content h1').filter({hasText:'Saved_From_Web'}).waitFor();
    const gain=page.locator('input[data-field="volume"]');
    await gain.fill('-9');
    await gain.press('Tab');
    await page.waitForFunction(()=>document.getElementById('log').textContent.includes('修改音量'));
    const roots={Layer:'音频层级',Bus:'混音总线',Action:'事件',Variable:'变量',Attenuation:'衰减',Effect:'效果',Conversion:'转换'};
    for(const [type,bucket] of Object.entries(roots)){
      if(type==='Layer'){
        await page.getByRole('button',{name:bucket,exact:true}).click();
        await page.locator('#new').click();
      }else await page.getByRole('button',{name:'在'+bucket+'中新建',exact:true}).click();
      assert.equal(await dialog.getByLabel('类型',{exact:true}).inputValue(),type);
      await dialog.getByLabel('名称').fill('Root_'+type);
      await dialog.getByRole('button',{name:'确定'}).click();
      await page.locator('#content h1').filter({hasText:'Root_'+type}).waitFor();
      await dialog.waitFor({state:'hidden'});
    }
    async function selectObject(path){
      await page.locator('#tree button[title="'+path+'"]').click();
      await page.waitForFunction(name=>document.querySelector('#props h3')?.textContent===name,path.split('/').pop());
    }
    async function change(label,operation){
      const control=page.getByLabel(label,{exact:true});
      const handle=await control.elementHandle();
      await operation(control);
      await page.waitForFunction(old=>!old.isConnected,handle);
      assert.equal(await page.locator('#notice.error').count(),0);
    }
    await selectObject('Layers/UI');
    assert(await page.getByLabel('继承上级输出').isDisabled());
    await change('输出 Bus',x=>x.selectOption({label:'Master Bus/Root_Bus'}));
    await selectObject('Layers/UI/Gameplay_Wheel/Saved_From_Web');
    const bus=page.getByLabel('输出 Bus');
    assert(await bus.isDisabled());
    assert.equal(await bus.locator('option:checked').textContent(),'Master Bus/Root_Bus');
    for(const name of ['输出','发送','效果','空间','转换']){
      const label='继承上级'+name;
      assert(await page.getByLabel(label).isChecked());
      await change(label,x=>x.uncheck());
      assert.equal(await page.getByLabel(label).isChecked(),false);
    }
    await change('输出 Bus',x=>x.selectOption({label:'Master Bus'}));
    await change('继承上级输出',x=>x.check());
    assert.equal(await bus.locator('option:checked').textContent(),'Master Bus/Root_Bus');
    await change('开启循环',x=>x.check());
    assert.equal(await page.getByLabel('循环方式').inputValue(),'infinite');
    await change('开启循环',x=>x.uncheck());
    assert.equal(await page.getByLabel('循环方式').count(),0);
    await change('开启循环',x=>x.check());
    await change('循环方式',x=>x.selectOption('count'));
    await change('播放总次数',async x=>{await x.fill('4');await x.press('Tab')});
    assert.equal(await page.getByLabel('播放总次数').inputValue(),'4');
    async function switchTo(target){
      await page.locator('#switchProject').click();
      await dialog.getByLabel('工程文件夹或 .hsp 文件路径').fill(target);
      await dialog.getByRole('button',{name:'确定'}).click();
    }
    await switchTo(alternate);
    await dialog.getByText(/请先保存/).waitFor();
    await dialog.getByRole('button',{name:'取消'}).click();
    await page.locator('#save').click();
    await page.waitForFunction(()=>document.getElementById('dirty').textContent==='已保存');
    await page.getByRole('button',{name:'音频素材',exact:true}).click();
    await page.getByText('UI_Wheel_Open.wav',{exact:true}).waitFor();
    await page.getByRole('button',{name:'工程平台',exact:true}).click();
    await page.locator('#content .row').filter({hasText:'Android'}).waitFor();
    await page.getByRole('button',{name:'编辑工具',exact:true}).click();
    await page.locator('#content .row').filter({hasText:'create_folder'}).click();
    assert(await dialog.isVisible());
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await switchTo(path.join(path.dirname(demo),'missing.hsp'));
    await dialog.getByText('找不到指定的 .hsp 工程文件').waitFor();
    await dialog.getByRole('button',{name:'取消'}).click();
    await switchTo(path.dirname(alternate));
    await page.waitForFunction(p=>document.querySelector('#project').title===p,alternate);
    assert.equal(await page.locator('#tree button[title="Layers/UI"]').count(),0);
    await page.reload();
    await page.waitForFunction(p=>document.querySelector('#project').title===p,alternate);
    await switchTo(demo);
    await page.locator('#tree button[title="Layers/UI"]').waitFor();
    console.log('PASS dirty protection, invalid path, folder and file switch, page reload');
    assert.deepEqual(errors,[]);
    console.log('PASS standalone Studio page, create child, edit gain, save, assets, platforms, command form');
  } finally {
    if(browser)await browser.close();
    host.stdin.end();
    const [code]=await exit;
    if(code!==0)process.exitCode=1;
  }
})().catch(e=>{console.error(e);process.exitCode=1});
