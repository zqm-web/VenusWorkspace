'use strict';
const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n};
const typeNames={Layer:'层',Container:'容器',Sound:'声音',Action:'事件',Bus:'总线',Variable:'变量',Track:'轨道',Segment:'片段',Attenuation:'衰减',Effect:'效果',Conversion:'转换'};
const buckets={Layers:'音频层级',Actions:'事件',Busses:'混音总线',Variables:'变量',Attenuations:'衰减',Effects:'效果',Conversions:'转换'};
const rootTypes = {Layers:['Layer','Container','Sound','Track','Segment'], Actions:['Action'], Busses:['Bus'],
 Variables:['Variable'], Attenuations:['Attenuation'], Effects:['Effect'], Conversions:['Conversion']};
const childTypes = {Layer:rootTypes.Layers, Container:['Sound','Container','Track','Segment'],
 Track:['Sound','Container','Segment'], Segment:['Track'], Bus:['Bus']};
const bucketOf = item => item.path.split('/')[0];
let activeBucket = '';
const categories={project:'工程与对象',editor:'事件',mixer:'混音',container:'容器',asset:'素材与转换',spatial:'空间'};
const names={create_item:'新建对象',rename_item:'重命名',move_item:'移动对象',duplicate_items:'复制对象',delete_item:'删除对象',create_action:'新建事件',set_item_property:'编辑对象属性',set_container_property:'编辑容器属性',create_bus:'新建总线',set_bus_volume_db:'总线音量',create_project_platform:'新增平台',rename_project_platform:'平台改名',add_project_language:'添加语言',create_conversion:'新建转换',create_attenuation:'新建衰减',save_project:'保存工程',undo:'撤销',redo:'重做'};
Object.assign(names,{
 create_parent:'插入上级对象',create_folder:'新建工程文件夹',rename_folder:'文件夹改名',move_folder:'移动文件夹',delete_folder:'删除空文件夹',
 add_child_to_container:'添加子对象',remove_child_from_container:'移除子对象',reorder_container_children:'调整子对象顺序',create_bus:'新建总线',
 rename_bus:'总线改名',move_bus:'移动总线',delete_bus:'删除总线',set_bus_pitch:'调整总线音高',set_bus_properties:'编辑总线属性',
 set_send:'设置发送',remove_send:'移除发送',set_send_level:'设置发送电平',set_field_group_field:'编辑属性组字段',set_field_group_mode:'设置属性组继承',
 clear_field_group_field_override:'清除属性覆盖',replace_field_group_effects:'设置效果链',replace_field_group_sends:'设置发送列表',
 set_binding:'绑定变量',remove_binding:'移除变量绑定',reorder_bindings:'调整绑定顺序',clear_bindings:'清除变量绑定',rebuild_field_group_local:'重建本地属性组',
 set_action_pack_targeting:'设置事件打包目标',set_project_platform_base:'更改基础平台',delete_project_platform:'移除平台',apply_project_platforms:'应用平台配置',
 set_project_languages:'设置工程语言',remove_project_language:'移除语言',set_default_language:'设置默认语言',set_default_conversion:'设置默认转换',
 set_object_conversion:'设置对象转换',set_conversion_fields:'编辑转换参数',set_conversion_rule_range:'设置转换规则范围',rename_attenuation:'衰减改名',
 delete_attenuation:'删除衰减',add_attenuation_dimension:'添加衰减维度',remove_attenuation_dimension:'移除衰减维度',set_build_pack_metadata_export:'设置包元数据导出',
 set_build_project_data_export:'设置工程数据导出',set_build_waveform_settings:'设置波形构建',set_pack_export_current_platform:'选择当前导出平台',
 set_pack_export_selected_platforms:'选择导出平台列表'
});
const labels={name:'名称',path:'对象位置',type:'类型',new_name:'新名称',parent:'上级对象',property:'属性',value:'值',platform_id:'平台',platform_ids:'平台列表',base_platform:'基础平台',object_id:'对象编号',volume:'音量',pitch:'音高',loopCount:'循环次数',mode:'播放模式',scheduleOffsetSec:'起播偏移',spatializationMix:'空间混合',maxDistance:'最大距离',rangeMin:'最小值',rangeMax:'最大值',defaultValue:'默认值',playType:'播放方式',is3DEnabled:'启用 3D'};
const tones={Layer:'#82d5bf',Container:'#a9bcf5',Sound:'#84c9d9',Bus:'#d3a9dc',Action:'#e1bd82',Variable:'#a5c1ea'};
const icon=t=>{const n=node('i','ico');const type=Object.hasOwn(typeNames,t)?t.toLowerCase():'folder';n.style.setProperty('--icon','url(icons/'+type+'.svg)');n.style.setProperty('--tone',tones[t]||'#aab5c2');return n};
let ws,selected='',tab='objects',catalog=[],revision=0,handler=null,working=false,toolGroup='project',toolQuery='';
const folded=new Set(), open=new Set();
const selectedRow=()=>ws?.items.find(i=>i.id===selected);
function notice(msg,error=false){$('notice').textContent=msg;$('notice').classList.toggle('error',error)}
async function api(op,data={}){const r=await fetch('api/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({generation:ws?.generation,...data})});const v=await r.json();if(!r.ok)throw Error(v.error||r.statusText);return v}
function button(text,fn,cls=''){const b=node('button',cls,text);b.type='button';b.onclick=()=>Promise.resolve().then(fn).catch(e=>notice(e.message,true));return b}
function openAncestors(id){let item=ws.items.find(i=>i.id===id);while(item){open.add(item.id);item=ws.items.find(i=>i.id===item.parent)}}
function pick(id){
 selected=id;const item=selectedRow();
 if(item){activeBucket=bucketOf(item);folded.delete(activeBucket);openAncestors(id)}
 return render().catch(e=>notice(e.message,true))
}
function pickBucket(key){
 selected='';activeBucket=key;folded.delete(key);
 return render().catch(e=>notice(e.message,true))
}
function changeTab(t){tab=t;render().catch(e=>notice(e.message,true))}
function renderTree(){
 const tree=$('tree');tree.replaceChildren();const q=$('search').value.toLowerCase().trim();
 const add=(row,depth)=>{const children=ws.items.filter(x=>x.parent===row.id);
 const b=button('',()=>pick(row.id),'branch'+(selected===row.id?' on':''));b.style.paddingLeft=(10+depth*13)+'px';
 const a=node('span','arrow',children.length?(open.has(row.id)?'▾':'▸'):'');b.append(a,icon(row.type),node('span','',row.name));b.title=row.path;
 a.onclick=ev=>{if(!children.length)return;ev.stopPropagation();if(open.has(row.id))open.delete(row.id);else open.add(row.id);renderTree()};
 tree.append(b);if(!q&&open.has(row.id))children.forEach(x=>add(x,depth+1))};
 if(q){ws.items.filter(x=>x.path.toLowerCase().includes(q)).forEach(x=>add(x,0));return}
 const groups=[...new Set([...Object.keys(buckets),...ws.items.map(x=>x.path.split('/')[0])])];
 for(const k of groups){const roots=ws.items.filter(x=>!x.parent&&x.path.split('/')[0]===k);
 const bar=node('div','bucket-bar');
 const toggle=button(folded.has(k)?'▸':'▾',()=>{if(folded.has(k))folded.delete(k);else folded.add(k);renderTree()},'fold');
 toggle.setAttribute('aria-label',(folded.has(k)?'展开':'折叠')+(buckets[k]||k));
 toggle.setAttribute('aria-expanded',String(!folded.has(k)));
 const b=button('',()=>pickBucket(k),'branch bucket'+(!selected&&activeBucket===k?' on':''));
 b.append(icon('folder'),node('span','',buckets[k]||k));bar.append(toggle,b);
 if(rootTypes[k]){
  const plus=button('＋',()=>create(k,null),'add-root');
  plus.setAttribute('aria-label','在'+buckets[k]+'中新建');plus.title=plus.getAttribute('aria-label');bar.append(plus)
 }
 tree.append(bar);
 if(!folded.has(k))roots.forEach(x=>add(x,1))}
}
function row(text,type,meta,action){const r=action?button('',action,'row'):node('div','row');r.append(icon(type),node('span','',text),node('span','minor',meta));return r}
function title(host,name,kind,crumb){host.append(node('div','crumb',crumb));const heading=node('div','title');heading.append(icon(kind),node('h1','',name));host.append(heading)}
function toolbar(host,...buttons){const t=node('div','tools');t.append(...buttons);host.append(t)}
function dialog(titleText,fields,submit){
 $('err').textContent='';$('dt').textContent=titleText;$('fields').replaceChildren();const controls=[];
 for(const f of fields){const wrap=node('label','field');wrap.append(node('span','',f.label));let input;
 if(f.options){input=node('select');for(const [v,label] of f.options)input.add(new Option(label,v))}
 else input=node(f.json?'textarea':'input');
 if(!f.options&&!f.json)input.type=f.type||'text';
 if(f.value!=null)input.value=typeof f.value==='object'?JSON.stringify(f.value,null,2):f.value;
 input.setAttribute('aria-label',f.label);input.required=!!f.required;wrap.append(input);$('fields').append(wrap);controls.push([f,input])}
 handler=async()=>{const data={};for(const [f,input] of controls){if(!input.value&&!f.required)continue;
 data[f.key]=f.json?JSON.parse(input.value):f.type==='number'?Number(input.value):f.boolean?input.value==='true':input.value}
 await submit(data)};$('dialog').showModal();controls[0]?.[1].focus();
}
$('cancel').onclick=$('dismiss').onclick=()=>$('dialog').close();
$('form').onsubmit=async e=>{e.preventDefault();if(working)return;const submit=$('form').querySelector('.accent');submit.disabled=true;try{await handler();$('dialog').close()}catch(err){$('err').textContent=err.message}finally{submit.disabled=false}};
async function edit(command,args={},label=names[command]||command,target=selectedRow()?.name||''){
 if(working)throw Error('上一项编辑正在保存');working=true;
 try{ws=await api('edit',{command,args,label,target});if(selected&&!selectedRow())selected='';await render();notice(label+' · 完成')}finally{working=false;refreshChanged()}
}
function create(key, parent){
 const item=selectedRow();
 key=key || (item?bucketOf(item):activeBucket) || 'Layers';
 const fixedRoot=parent===null;
 if(parent===undefined)parent=item&&childTypes[item.type]?item:null;
 const canChooseParent=!fixedRoot&&(key==='Layers'||key==='Busses');
 const types=canChooseParent?rootTypes[key]:parent?childTypes[parent.type]:rootTypes[key];
 if(!types?.length)return;
 const fields=[{key:'type',label:'类型',options:types.map(t=>[t,typeNames[t]+' · '+t]),
  value:parent?.type==='Layer'?'Container':parent?childTypes[parent.type][0]:types[0]}, {key:'name',label:'名称',required:true}];
 if(canChooseParent)fields.push({key:'parent',label:'上级位置',options:[]});
 if(key==='Variables')fields.push({key:'kind',label:'变量类型',options:[['Step','离散'],['Smooth','连续']]});
 dialog('新建对象 · '+(parent?.path||buckets[key]),fields,async ({type,name,kind,parent:parentId})=>{
  const destination=canChooseParent?ws.items.find(r=>r.id===parentId):parent;
  const before=new Set(ws.items.map(i=>i.id));
  const command=({Bus:'create_bus',Conversion:'create_conversion',Attenuation:'create_attenuation',Action:'create_action'})[type]||'create_item';
  const args={name};
  if(command==='create_item'){args.type=type;if(destination)args.parent=destination.id;if(kind)args.kind=kind}
  if(type==='Bus'&&destination)args.parent_bus_id=destination.handle;
  await edit(command,args,'新建'+typeNames[type],name);
  const added=ws.items.find(i=>!before.has(i.id)&&i.type===type&&i.name===name)
   || ws.items.find(i=>!before.has(i.id)&&i.type===type);
  if(added){$('search').value='';await pick(added.id)}
 });
 if(canChooseParent){
  const type=$('fields').querySelector('[aria-label="类型"]');
  const place=$('fields').querySelector('[aria-label="上级位置"]');
  function locations(preferred){
   const choices=ws.items.filter(r=>childTypes[r.type]?.includes(type.value));
   place.replaceChildren(new Option(key==='Busses'?'主总线（Master Bus）':buckets[key]+'根目录',''));
   for(const r of choices)place.add(new Option(r.path,r.id));
   place.value=choices.some(r=>r.id===preferred)?preferred:'';
  }
  locations(parent?.id);type.onchange=()=>locations(place.value)
 }
}
function rename(){const item=selectedRow();dialog('重命名',[{key:'new_name',label:'对象名称',value:item.name,required:true}],args=>edit('rename_item',{path:item.id,...args}))}
function commandForm(c,preset={}){if(!c)return;const s=c.inputSchema,required=s.required||[];
 const fields=Object.entries(s.properties||{}).map(([key,p])=>({key,label:(labels[key]||key)+(required.includes(key)?'':'（可选）'),required:required.includes(key),
 type:['integer','number'].includes(p.type)?'number':'text',json:['object','array'].includes(p.type)||(!p.type&&!p.enum),boolean:p.type==='boolean',
 options:p.enum?[...(!required.includes(key)?[['','—']]:[]),...p.enum.map(v=>[v,String(v)])]:p.type==='boolean'?[['','—'],['true','是'],['false','否']]:null,value:preset[key]}));
 dialog(names[c.command]||c.displayName,fields,args=>edit(c.command,args,names[c.command]||c.displayName));
}
function objectContent(container,item,info){
 title(container,item.name,item.type,item.path.split('/').join('  /  '));
 container.append(node('div','sub',(typeNames[item.type]||item.type)+' · '+item.type));
 const actions=[button('＋ 新建对象',create),button('重命名',rename)];
 if(['Layer','Container','Track'].includes(item.type))actions.push(button('导入 WAV',()=>$('file').click()));
 toolbar(container,...actions);const kids=ws.items.filter(i=>i.parent===item.id);
 container.append(node('h2','','下级对象 · '+kids.length));const list=node('div','list');
 for(const c of kids)list.append(row(c.name,c.type,typeNames[c.type]||c.type,()=>pick(c.id)));
 if(!kids.length)list.append(node('div','empty','没有下级对象'));container.append(list);
 if(info.steps){container.append(node('h2','','事件步骤'));
 const targets=ws.items.filter(i=>['Sound','Container','Layer','Segment'].includes(i.type));
 if(targets.length && (!info.steps.length || (info.steps.length===1 && info.steps[0].type==='Play')))toolbar(container,button('设置播放目标',()=>dialog('设置播放目标',[
 {key:'target',label:'播放对象',options:targets.map(i=>[String(i.handle),i.path]),value:String(info.steps[0]?.targetObjectID||targets[0].handle),required:true}],
 args=>edit('set_item_property',{path:item.id,property:'steps',value:[{...(info.steps[0]||{}),type:'Play',targetObjectID:Number(args.target)}]},'设置播放目标',item.name))));
 for(const step of info.steps){const dest=ws.items.find(i=>i.handle===step.targetObjectID);container.append(row(step.type,'Action',dest?.path||'',dest?()=>pick(dest.id):null))}}
 if(item.type==='Sound'&&info.asset_path){container.append(node('h2','','音频素材'));container.append(row(info.asset_path.split(/[\\/]/).pop(),'Sound',String(info.source_id||'')))}
}
function propertyRow(label,input){
 input.setAttribute('aria-label',label);const field=node('label','prop');field.append(node('span','',label),input);return field
}
function bindEdit(input,apply){
 input.onchange=async()=>{
  if(!input.reportValidity())return;
  input.disabled=true;
  try{await apply()}catch(e){await render();notice(e.message,true)}
 }
}
function loopControls(item,value){
 const box=node('div'), enabled=node('input');enabled.type='checkbox';enabled.checked=value!==1;
 const write=n=>edit('set_item_property',{path:item.id,property:'loopCount',value:n},'修改循环',item.name);
 bindEdit(enabled,()=>write(enabled.checked?0:1));box.append(propertyRow('开启循环',enabled));
 if(value!==1){
  const mode=node('select');mode.add(new Option('无限循环','infinite'));mode.add(new Option('指定次数','count'));
  mode.value=value===0?'infinite':'count';bindEdit(mode,()=>write(mode.value==='infinite'?0:2));
  box.append(propertyRow('循环方式',mode));
  if(value>1){
   const count=node('input');count.type='number';count.min=2;count.max=2147483647;count.required=true;count.value=value;
   bindEdit(count,()=>write(count.valueAsNumber));box.append(propertyRow('播放总次数',count))
  }
 }
 return box
}
const groupNames={output:'输出',send:'发送',effect:'效果',spatialRating:'空间',conversion:'转换'};
const sectionGroups={output:'output',send:'send',effects:'effect',rating:'spatialRating',conversion:'conversion'};
function fieldGroup(host,item,chain,group){
 const local=chain[0].fieldGroups?.shared?.[group];
 if(!local)return false;
 const inherited=!!item.parent&&local.inherit;
 const common={definition_guid:item.id,scope:'Shared',group};
 const flag=node('input');flag.type='checkbox';flag.checked=inherited;flag.disabled=!item.parent;
 if(!item.parent)flag.title='顶层对象没有上级';
 const label='继承上级'+groupNames[group];
 bindEdit(flag,()=>edit('set_field_group_mode',{...common,mode:flag.checked?'Inherit':'Local'},label,item.name));
 host.append(propertyRow(label,flag));
 const source=chain.find((i,index)=>{
  const setting=i.fieldGroups?.shared?.[group];
  return setting&&(!setting.inherit||index===chain.length-1)
 });
 const values=source?.fieldGroups.shared[group].values||{};
 function reference(field,kind,title,defaultLabel){
  const choices=ws.items.filter(r=>r.type===kind), selector=node('select');
  if(defaultLabel)selector.add(new Option(defaultLabel,''));
  for(const r of choices)selector.add(new Option(r.path.substring(r.path.indexOf('/')+1),r.id));
  const stored=values[field];
  selector.value=choices.some(r=>r.id===stored)?stored:
    (kind==='Bus'?choices.find(r=>!r.parent)?.id:'')||'';
  selector.disabled=inherited;selector.dataset.field=field;
  bindEdit(selector,()=>edit('set_field_group_field',{...common,field,value:selector.value||null},'修改'+title,item.name));
  host.append(propertyRow(title,selector))
 }
 if(group==='output')reference('outputBusRef','Bus','输出 Bus');
 if(group==='conversion')reference('settingsRef','Conversion','转换设置','工程默认');
 return true
}
let detailState,details;
function getDetails(id){
 if(detailState!==ws){detailState=ws;details=new Map()}
 if(!details.has(id)){
  const cache=details;
  cache.set(id,api('info',{id}).catch(e=>{cache.delete(id);throw e}))
 }
 return details.get(id)
}
function properties(item,info,chain){
 const host=$('props');host.replaceChildren(node('h3','',item.name),node('p','sub',(typeNames[item.type]||item.type)+' · '+item.type));
 const components=Object.values(info.components||{}), available=catalog.find(c=>c.command==='set_item_property')?.inputSchema?.properties.property.enum||[];
 const drawn=new Set();function section(s,parent){const group=node('section','group');const groupId=sectionGroups[s.id];
 let count=groupId&&fieldGroup(group,item,chain,groupId)?1:0;
 for(const f of s.children||[]){if(f.children){if(section(f,group))count++;continue}
 const k=f.field;if(!available.includes(k)||drawn.has(k)||f.readOnly)continue;
 const c=components.find(c=>c&&Object.hasOwn(c,k));if(!c||!['number','boolean','string'].includes(typeof c[k]))continue;
 if(k==='loopCount'){group.append(loopControls(item,c[k]));drawn.add(k);count++;continue}
 const wrap=node('label','prop');wrap.append(node('span','',(labels[k]||f.label||k)+(f.suffix||'')));let input;
 if(typeof c[k]==='boolean'){input=node('input');input.type='checkbox';input.checked=c[k]}
 else if(Array.isArray(f.options)&&f.options.length&&f.options.every(o=>o&&o.value!=null)){input=node('select');for(const o of f.options)input.add(new Option(({Random:'随机',Sequence:'顺序',Match:'匹配',Blend:'混合',Single:'单次',Queue:'队列'})[o.text]||o.text||o.label||o.name||String(o.value),o.value));input.value=c[k]}
 else{input=node('input');input.type=typeof c[k]==='number'?'number':'text';input.step='any';if(f.min!=null)input.min=f.min;if(f.max!=null)input.max=f.max;input.value=c[k]}
 input.dataset.field=k;input.onchange=async()=>{if(!input.reportValidity())return;const value=input.type==='checkbox'?input.checked:typeof c[k]==='number'?Number(input.value):input.value;
 try{await edit('set_item_property',{path:item.id,property:k,value},'修改'+(labels[k]||f.label),item.name)}catch(e){notice(e.message,true);await render()}};
 if(f.type==='slider' && input.type==='number' && f.min!=null && f.max!=null){
 const controls=node('div','slider-value'), slider=node('input');slider.type='range';slider.min=f.min;slider.max=f.max;
 slider.step=String(10**-(f.decimals||0));slider.value=input.value;slider.setAttribute('aria-label',labels[k]||f.label);
 slider.oninput=()=>{input.value=slider.value};slider.onchange=()=>input.onchange();controls.append(slider,input);wrap.append(controls)
 }else wrap.append(input);
 group.append(wrap);drawn.add(k);count++}
 if(count){group.prepend(node('h3','',(groupId&&groupNames[groupId]+' · 共享')||({Playback:'播放',Mixing:'混音',Spatial:'空间',Selection:'选择',Rating:'空间'})[s.title]||s.title||s.id||'属性'));parent.append(group)}return count}
 for(const s of info.schema?.sections||[])section(s,host);
 host.append(button('更多对象属性',()=>commandForm(catalog.find(c=>c.command==='set_item_property'),{path:item.id})));
}
function editorTools(container){
 title(container,'编辑工具','Effect','工程 / 编辑工具');const group=node('div','tabslist');
 for(const k of [...new Set(catalog.map(c=>c.category))])group.append(button(categories[k]||k,()=>{toolGroup=k;render()},k===toolGroup?'on':''));container.append(group);
 const list=node('div','list');for(const c of catalog.filter(c=>c.category===toolGroup))list.append(row(names[c.command]||c.displayName,'Effect',c.command,()=>commandForm(c)));container.append(list)
}
async function render(){
 const seq=++revision,here=tab,item=selectedRow();$('project').textContent=ws.name;$('project').title=ws.path;
 $('dirty').textContent=ws.dirty?'有未保存修改':'已保存';$('save').disabled=!ws.dirty;$('undo').disabled=!ws.undo;$('redo').disabled=!ws.redo;
 $('count').textContent=ws.items.length+' 个对象 · '+ws.platforms.length+' 个平台';document.body.classList.toggle('wide',here!=='objects');
 for(const b of $('nav').children)b.classList.toggle('on',b.dataset.tab===here);
 $('log').replaceChildren(...ws.log.map(e=>{const l=node('div','entry',e.action);l.append(node('span','',e.target));return l}));
 renderTree();const content=node('div');
 if(here==='objects'&&item){const reads=[getDetails(item.id)];
 for(let r=item;r.parent;){r=ws.items.find(p=>p.id===r.parent);if(!r)break;reads.push(getDetails(r.id))}
 const chain=await Promise.all(reads);if(seq!==revision)return;
 objectContent(content,item,chain[0]);properties(item,chain[0],chain)}
 else if(here==='tools')editorTools(content);
 else if(here==='platforms'){title(content,'工程平台','Conversion','工程 / 平台');toolbar(content,button('＋ 新增平台',()=>commandForm(catalog.find(c=>c.command==='create_project_platform'))));for(const p of ws.platforms)content.append(row(p.name,'Conversion',p.basePlatform,()=>commandForm(catalog.find(c=>c.command==='rename_project_platform'),{platform_id:p.id,new_name:p.name})))}
 else if(here==='assets'){const data=await api('assets');if(seq!==revision)return;title(content,'音频素材','Sound','工程 / 素材');const assets=data.assets||data.items||[];content.append(node('h2','','素材 · '+assets.length));for(const a of assets)content.append(row(a.name||a.relative_path||a.path||String(a.source_id),'Sound',[a.format, a.sample_rate ? a.sample_rate/1000+' kHz':'', a.duration_sec!=null ? a.duration_sec+' s':''].filter(Boolean).join(' · ')))}
 else{
  const key=activeBucket||'Layers';title(content,buckets[key]||key,'folder','工程');
  toolbar(content,button('＋ 新建对象',()=>create(key,null)));
  for(const r of ws.items.filter(i=>!i.parent&&bucketOf(i)===key))content.append(row(r.name,r.type,typeNames[r.type],()=>pick(r.id)));
  $('props').replaceChildren()
 }
 if(seq===revision)$('content').replaceChildren(content)
}
$('new').onclick=()=>create();$('search').oninput=renderTree;
for(const b of $('nav').children)b.onclick=()=>changeTab(b.dataset.tab);
for(const [id,cmd] of [['save','save_project'],['undo','undo'],['redo','redo']])$(id).onclick=()=>edit(cmd).catch(e=>notice(e.message,true));
$('file').onchange=async()=>{const f=$('file').files[0],dest=selectedRow(),source=ws;$('file').value='';if(!f||!dest)return;
 try{if(f.size>23000000)throw Error('请选择小于 23 MB 的 WAV');const bytes=new Uint8Array(await f.arrayBuffer());let raw='';for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768));if(source!==ws)throw Error('工程已改变，请重新选择素材');let top=dest;while(top.parent)top=ws.items.find(i=>i.id===top.parent);
 ws=await api('import',{id:dest.id,pack:top.id,name:f.name,bytes:btoa(raw)});await render();notice('已导入 '+f.name)}catch(e){notice(e.message,true)}};
async function showProject(state){
 ws=state;tab='objects';activeBucket='Layers';selected='';
 folded.clear();open.clear();$('search').value='';
 for(const k of Object.keys(buckets))if(!['Layers','Actions'].includes(k))folded.add(k);
 for(const el of document.querySelectorAll('main, nav, .actions'))el.inert=false;
 await render();
 notice('已打开 '+ws.name);
}
$('switchProject').onclick=()=>{
 if(working)return;
 dialog('更换工程',[{key:'path',label:'工程文件夹或 .hsp 文件路径',value:ws?.path||'',required:true}],async data=>{
  working=true;
  try{
   const commands=await api('catalog');
   const state=await api('switch',data);
   catalog=commands;
   await showProject(state)
  }finally{working=false}
 })
};
let visible = true, pendingRefresh = false, reading = false, initialized = false;
function canRefresh(){
 return visible && !document.hidden && !working && !$('dialog').open &&
   !document.activeElement?.closest('#inspector input, #inspector select');
}
async function refreshChanged(){
 if(!pendingRefresh || reading || !initialized || !canRefresh())return;
 pendingRefresh=false;reading=true;
 const previous=ws;
 try{
  const latest=await api('state');
  if(ws!==previous || !canRefresh()){pendingRefresh=true;return}
  if(latest.generation!==ws?.generation){await showProject(latest);return}
  ws=latest;
  if(selected&&!selectedRow())selected='';
  await render()
 }catch(e){notice(e.message,true)}
 finally{reading=false;if(pendingRefresh&&canRefresh())queueMicrotask(refreshChanged)}
}
function requestRefresh(){pendingRefresh=true;refreshChanged()}
document.addEventListener('workspace:revision',requestRefresh);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)requestRefresh()});
window.addEventListener('message',event=>{
 if(event.source!==parent || !/^http:\/\/127\.0\.0\.1:\d+$/.test(event.origin) ||
    event.data?.type!=='workspace-tool-visibility')return;
 const next=event.data.visible===true;
 if(next&&!visible)requestAnimationFrame(requestRefresh);
 visible=next
});
$('dialog').addEventListener('close',refreshChanged);
document.addEventListener('focusout',()=>setTimeout(refreshChanged,0));
(async()=>{
 for(const el of document.querySelectorAll('main, nav, .actions'))el.inert=true;
 $('switchProject').disabled=true;
 try{
  catalog=await api('catalog');
  await showProject(await api('state'))
 }catch(e){$('project').textContent='未打开工程';notice(e.message,true)}
 finally{$('switchProject').disabled=false;initialized=true;refreshChanged()}
})();
