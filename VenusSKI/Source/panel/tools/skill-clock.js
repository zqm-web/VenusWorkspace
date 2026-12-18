(() => {
  const card = document.getElementById('skill-clock-card');
  if (!card) return;
  const field = key => card.querySelector('[data-clock="'+key+'"]');
  const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  const fmt = t => Number(t).toFixed(3)+' s';
  let instance='', port=0, restartAt=0;
  let data=null, skills=[], skillId=0, recordId='', target='skill', status={};
  let busy=false, polling=false, pending=Promise.resolve(), error='', pollError='', formKey='';
  let libraryAt=0, catalogAt=0, statusRecord='', recordOptions='', repairOptions='';
  let pendingLabel='', notice='', noticeScope='', formOrigin=null, cursorError='', quickError='', quickScope='';
  let endEdit=0;
  const picker = createClockSkillPicker(field, selectSkill);
  const visible=()=>card.classList.contains('on') && document.getElementById('tabp-tools').classList.contains('on') && !document.hidden;
  async function host(request) {
    let response = await callIPC('Local Tool', {toolId:'skill-clock',localInstance:instance,request});
    const end=Date.now()+11000;
    while(response?.localPending && Date.now()<end) {
      await sleep(50);
      response=await callIPC('Local Tool',{action:'poll',localTicket:response.localTicket});
    }
    if(response?.localRetired) instance='';
    if(response?.error==='localToolNotInstalled') throw Error('请先运行 SkillClock/install.ps1 -UnityProject 指定 Unity 工程并安装同步工具。');
    if(!response?.success) throw Error(response?.error||'同步工具未响应。');
    instance=response.localInstance||instance;
    return response;
  }
  async function ask(request) {
    const submitted=await host({...request,port});
    if(!submitted.ticket) return submitted;
    const deadline=Date.now()+20000;
    while(Date.now()<deadline) {
      await sleep(85);
      const result=await host({action:'result',ticket:submitted.ticket});
      if(!result.waiting) return result;
    }
    throw Error('操作尚未返回，请检查工程记录。');
  }
  async function endpoint() {
    const service=command=>callIPC('Local Tool',{action:'service',toolId:'harken-receiver',command});
    let s=await service('status');
    if (!panelBridge && !s.success && s.error) throw Error(s.error);
    if(s.updateAvailable && Date.now()-restartAt>30000) {
      restartAt=Date.now();s=await service('restart');
    }
    if(s.state==='notInstalled') {port=0;throw Error('请先安装 Harken 接收程序（HarkenReceiver/install.ps1），再读取工程记录。');}
    if(!s.port) {port=0;throw Error(s.state==='stopped'?'接收程序已关闭，工程数据暂时读不到。到「Harken 导入编排」里开启后可用。':'正在连接工程数据服务…');}
    port=s.port;
  }
  const current = () => data?.records.find(r=>r.id===recordId && r.skill===skillId);
  const keyOf = m => JSON.stringify(m.link?[m.track,m.id,m.link]:[m.track,m.id,m.title,m.name]);
  const live = r => r?.marker && data?.markers.find(m=>keyOf(m)===keyOf(r.marker));
  function picked() {
    const markers=(data?.markers||[]).filter(m=>m.selected);
    const marker=markers.length===1?markers[0]:null;
    const rows=marker?data.records.filter(r=>r.marker && keyOf(r.marker)===keyOf(marker)):[];
    return {markers,marker,row:rows.length===1?rows[0]:null,ambiguous:rows.length>1};
  }
  function paintPicked() {
    const {markers,marker,row,ambiguous}=picked();
    field('pickedBox').hidden=target!=='skill'||!markers.length;
    field('pickedName').textContent=marker?marker.title+' / #'+marker.id+' '+marker.name:'已选中多个循环标记';
    const label=skills.find(s=>s.id===row?.skill)?.title||row?.title||'技能';
    field('pickedOwner').textContent=row?label+' · '+row.skill:
      !marker?'请选择一个循环标记':ambiguous?'标记对应多条技能记录':'未关联技能';
    field('openPicked').hidden=!row;
    field('openPicked').textContent=row&&!row.nativeLink?'沿用旧关联并切到 Unity':'切到 Unity 技能';
    field('linkPicked').hidden=!marker||!!row||ambiguous||!!marker.link||!skillId;
    field('linkPicked').textContent='关联「'+(skills.find(s=>s.id===skillId)?.title||skillId)+'」';
  }
  const scope = () => JSON.stringify([data?.project,data?.path,skillId,recordId,target]);
  const seconds = value => Number(value).toFixed(3);
  function chooseRecord(preferred=recordId) {
    const matches=(data?.records||[]).filter(r=>r.skill===skillId);
    recordId=(matches.find(r=>r.id===preferred)||matches[0])?.id||'';
    if(formKey!==scope()) formKey='';
  }
  function accept(next) {
    if(!data || next.project!==data.project || next.path!==data.path) {
      recordId='';formKey='';statusRecord='';status={};error='';
      notice='';picker.close();
      catalogAt=0;
    }
    data=next;
    chooseRecord();
    if(formKey && current()?.origin!==formOrigin) {
      formKey='';
      error='同步起点已更新，请按新起点重新创建循环标记。';
    }
  }
  function followHint(rec, marker) {
    if(status.active) {
      const source=data?.records.find(r=>r.id===status.record);
      if(status.record && status.record!==recordId && Number.isFinite(status.origin))
        return '沿用「'+(source?.title||source?.skill||status.source||'原记录')+'」的起点 · '+seconds(status.origin)+' 秒';
      if(!status.ready) return '正在等待 Unity 预览…';
      return status.playing?'Nuendo 播放中':'随 Nuendo 播放头定位';
    }
    if(!data) return '等待读取 Nuendo 工程';
    if(!skillId) return '先选择技能';
    if(rec?.creating || (rec?.marker && !marker)) return '先核对下方的循环标记';
    if(!Number.isFinite(rec?.origin)) return '设定起点或创建循环标记后可开启';
    return '开启后，'+(target==='show'?'表现轨':'技能画面')+'随播放头移动';
  }
  function paintRecords() {
    const rows=(data?.records||[]).filter(r=>r.skill===skillId);
    field('recordBox').hidden=rows.length<2;
    if(rows.length<2) return;
    const signature=JSON.stringify(rows);
    if(signature!==recordOptions) {
      recordOptions=signature;
      field('record').replaceChildren(...rows.map(r=>new Option(r.marker?
        '#'+r.marker.id+' '+r.marker.name:'起点 '+fmt(r.origin),r.id)));
    }
    field('record').value=recordId;
  }
  function paintRepair(rec) {
    const needsRepair=!!rec && (!!rec.creating || (!!rec.marker && !live(rec)));
    field('repair').hidden=!needsRepair;
    if(!needsRepair) return;
    const choices=data.markers.filter(m=>!data.records.some(r=>r.id!==rec.id && r.marker?.track===m.track && r.marker.id===m.id));
    const signature=JSON.stringify([rec.id,choices]);
    if(repairOptions!==signature) {
      repairOptions=signature;
      const picker=field('markerPick'),old=picker.value;
      picker.replaceChildren(new Option('选择工程中的循环标记',''),
        ...choices.map(m=>new Option(m.title+' / #'+m.id+' '+m.name,keyOf(m))));
      if(choices.some(m=>keyOf(m)===old)) picker.value=old;
    }
    field('repairBind').disabled=!field('markerPick').value;
    field('retry').hidden=!rec.creating?.postedId&&!rec.creating?.link;
    field('keep').hidden=!rec.creating;
  }
  function render() {
    const rec=current(), marker=live(rec), archived=!!rec?.marker, uncertain=!!rec?.creating;
    const following=!!status.active, hasPoint=Number.isFinite(rec?.origin);
    const editing=formKey!=='' && formKey===scope() && !archived && !uncertain;
    field('controls').disabled=busy;
    field('targetSkill').setAttribute('aria-pressed',String(target==='skill'));
    field('targetShow').setAttribute('aria-pressed',String(target==='show'));
    field('skillLabel').textContent=target==='show'?'关联技能':'当前技能';
    field('project').textContent=data?.path?.split(/[\\/]/).pop()||'';
    picker.update(skills,skillId,data?.records||[]);paintRecords();paintRepair(rec);paintPicked();
    field('follow').setAttribute('aria-checked',String(following));
    field('followLabel').textContent=following?(status.ready?'已开启':'连接中'):'关闭';
    field('followHint').textContent=followHint(rec,marker);
    field('followBar').dataset.mode=following?'on':(hasPoint&&!uncertain&&(!archived||marker)?'ready':'off');
    field('follow').disabled=!following && (!data || !hasPoint || uncertain || (archived&&!marker));
    field('time').hidden=!following||!status.ready;
    if(!field('time').hidden) {
      field('nuendoTime').textContent=Number.isFinite(status.nuendo)?fmt(status.nuendo):'—';
      field('unityTime').textContent=Number.isFinite(status.unity)?fmt(status.unity):'—';
    }
    field('position').dataset.archived=String(archived);
    field('phase').textContent=archived?(marker?'已存档':'标记缺失'):'位置待定';
    field('owner').hidden=!skillId;
    field('owner').textContent=skills.find(s=>s.id===skillId)?.title || rec?.title || String(skillId||'');
    field('readingLabel').textContent=archived?'循环标记范围':(hasPoint?'已保存的起点':'同步起点');
    field('reading').textContent=archived?(marker?seconds(marker.start)+' — '+seconds(marker.end):'未找到标记'):
      (hasPoint?seconds(rec.origin):'未设定');
    field('reading').dataset.empty=String(!hasPoint || (archived&&!marker));
    field('unit').hidden=archived?!marker:!hasPoint;
    field('markerName').hidden=!archived;
    if(archived) field('markerName').textContent=rec.marker.title+' / #'+rec.marker.id+' '+rec.marker.name;
    field('origin').hidden=archived||uncertain||editing;
    field('origin').textContent=hasPoint?'用当前播放头更新':'用播放头设为起点';
    field('origin').disabled=!data||!skillId;
    field('begin').hidden=!hasPoint||archived||uncertain||editing;
    field('quickArchive').hidden=archived||uncertain||editing;
    field('quickArchive').disabled=!data||!skillId;
    field('archiveError').hidden=field('quickArchive').hidden || quickScope!==scope() || !quickError;
    field('archiveError').textContent=quickError;
    field('rangeHelp').hidden=field('quickArchive').hidden||!field('archiveError').hidden;
    const usingOther=following && !!status.record && status.record!==recordId;
    const canUseOrigin=usingOther && !status.looping && hasPoint && !uncertain && (!archived||!!marker);
    field('useOrigin').hidden=!canUseOrigin;
    field('loop').hidden=!marker||!!status.looping;
    field('sessionActions').hidden=!canUseOrigin&&!status.looping;
    field('loopOwner').hidden=field('stopLoop').hidden=!status.looping;
    if(status.looping) {
      const row=data?.records.find(r=>r.id===status.loopRecord);
      field('loopOwner').textContent='循环试听 · '+(row?.title||status.source||'当前标记');
    }
    field('form').hidden=!editing;
    const endValid=field('end').valueAsNumber>rec?.origin;
    field('commit').disabled=!editing||!field('name').value.trim()||!endValid;
    const invalidEnd=editing && !!field('end').value && !endValid;
    field('validation').textContent=editing && cursorError ? cursorError : invalidEnd?'终点须晚于起点 '+seconds(rec.origin)+' 秒。':'';
    field('validation').hidden=!field('validation').textContent;
    field('end').setAttribute('aria-invalid',String(invalidEnd));
    const resolvedMarkerError=marker && status.error==='循环标记已找不到或名称已经更改，请重新绑定。';
    const sessionError=!resolvedMarkerError && status.record===recordId && status.path===data?.path?status.error:'';
    let message=pendingLabel||error||pollError||sessionError||data?.warning||'';
    if(!message && uncertain) message='标记创建尚待核对，请核对已有标记。';
    if(!message && archived && !marker)
      message=field('markerPick').options.length<2?'请在 Nuendo 恢复或创建循环标记，再回到这里关联。':'请选择工程中对应的循环标记，再点「关联此标记」。';
    field('state').dataset.tone=message&&!pendingLabel?'error':'info';
    if(!message && noticeScope===scope()) message=notice;
    if(!message && !status.looping && status.active && status.record===recordId) message=status.loopNotice||'';
    field('state').hidden=!message;
    if(field('state').textContent!==message) field('state').textContent=message;
  }
  async function refresh(force=false) {
    if(!force && !visible()) return;
    if(force||Date.now()>=libraryAt) {
      await endpoint();accept(await ask({action:'library'}));libraryAt=Date.now()+500;
    }
    status=await host({action:'status'});
    if(status.active) {
      target=status.target||'skill';
      if(status.record && status.path===data?.path && statusRecord!==status.record) {
        const row=data.records.find(r=>r.id===status.record);
        if(row) {skillId=target==='skill'?(status.skill||row.skill):row.skill;chooseRecord(row.id);}
      }
    }
    statusRecord=status.active?status.record:'';
    if(Date.now()>=catalogAt) {
      catalogAt=Date.now()+10000;
      const catalog=await ask({action:'skills'});
      skills=catalog.skills.sort((a,b)=>a.id-b.id);
      if(target==='skill' && !status.active) skillId=catalog.current||0;
      else if(!skillId) skillId=catalog.current||0;
      chooseRecord();
    }
    pollError='';
  }
  function action(fn,label='') {
    if(busy)return;
    const context=scope(), revision=data?.revision;
    busy=true;error='';quickError='';notice='';pendingLabel=label;render();
    pending=pending.then(async()=>{
      try{
        if(context!==scope() || revision!==data?.revision) throw Error('工程或记录已更换，请重新操作。');
        await fn();
      } catch(e){error=e.message;}
      try{await refresh(true);}catch(e){pollError=e.message;libraryAt=0;}
      busy=false;pendingLabel='';render();
    });
  }
  function request(op,extra={}) {
    if(!data) throw Error('请先打开已保存的 Nuendo 工程。');
    return ask({action:op,project:data.project,path:data.path,revision:data.revision,record:recordId,target,...extra});
  }
  function changeTarget(next) {
    if(target===next)return;
    action(async()=>{
      const wasActive=status.active;
      if(wasActive) await host({action:'stop'});
      target=next;status={};formKey='';catalogAt=0;
      if(wasActive) {notice='已关闭上一预览的跟随。';noticeScope=scope();}
    },'正在切换预览目标…');
  }
  field('targetSkill').onclick=()=>changeTarget('skill');
  field('targetShow').onclick=()=>changeTarget('show');
  field('openPicked').onclick=()=>{
    const {marker,row}=picked();
    if(!marker||!row)return;
    action(async()=>{
      let selected=marker;
      if(!row.nativeLink){
        const linked=await request('linkPicked',{record:row.id,skill:row.skill,title:row.title,marker});
        accept(linked);
        selected=linked.markers.find(m=>m.track===marker.track && m.id===marker.id && m.selected && m.link);
        if(!selected) throw Error('标记已关联，当前选择已变化。');
      }
      const reply=await request('openPicked',{record:row.id,skill:row.skill,marker:selected});
      if(reply.current!==row.skill) throw Error('Unity 未确认切换到标记对应的技能。');
      skillId=row.skill;chooseRecord(row.id);
    },'正在打开标记对应的技能…');
  };
  field('linkPicked').onclick=()=>{
    const {marker,row,ambiguous}=picked(), skill=skills.find(s=>s.id===skillId);
    if(!marker||marker.link||row||ambiguous||!skill)return;
    const key=current()&&!current().marker&&!current().creating?recordId:crypto.randomUUID();
    action(async()=>{
      accept(await request('linkPicked',{record:key,skill:skill.id,title:skill.title,marker}));
      chooseRecord(key);
      notice='已关联，请保存 Nuendo 工程。'; noticeScope=scope();
    });
  };
  function selectSkill(id) {
    action(async()=>{
      if(target==='skill') {
        try {
          const reply=await ask({action:'selectSkill',skill:id});
          if(reply.current!==id) throw Error('Unity 未切换到所选技能。');
        } catch(e){catalogAt=0;throw e;}
      }
      skillId=id;chooseRecord();
    },target==='skill'?'正在切换 Unity 技能…':'正在读取关联技能…');
  }
  field('record').onchange=()=>{
    const id=field('record').value;
    action(async()=>{
      chooseRecord(id);
      if(status.active) accept(await request('followRecord'));
    });
  };
  field('origin').onclick=()=>action(async()=>{
    const item=skills.find(s=>s.id===skillId);
    if(!item) throw Error('请选择当前技能。');
    const id=recordId||crypto.randomUUID();
    accept(await request('setOrigin',{record:id,skill:item.id,title:item.title}));
    chooseRecord(id);
  },'正在保存播放头位置…');
  field('useOrigin').onclick=()=>action(async()=>accept(await request('followRecord')),'正在切换跟随起点…');
  field('follow').onclick=()=>action(async()=>{
    if(status.active) await host({action:'stop'});
    else accept(await request('followRecord'));
  },status.active?'正在关闭跟随…':'正在开启跟随…');
  field('begin').onclick=()=>{
    error='';quickError='';cursorError='';formKey=scope();formOrigin=current()?.origin;
    field('name').value=current()?.title||String(skillId);
    field('end').value='';
    render();
    field('end').focus({preventScroll:true});
    field('form').scrollIntoView({block:'nearest'});
    const generation=++endEdit, opened=formKey;
    pending=pending.then(async()=>{
      if(generation!==endEdit || formKey!==opened) return;
      try {
        const {position}=await request('cursor');
        if(generation===endEdit && formKey===opened && position>formOrigin) {
          field('end').value=String(position);
          render();
        }
      } catch {
        // A running or unavailable transport still allows manual entry.
      }
    });
  };
  field('takeEnd').onclick=()=>action(async()=>{
    ++endEdit;
    cursorError='';
    try {
      const {position}=await request('cursor');
      if(!(position>current().origin)) throw Error('请把播放头移到同步起点之后，再取终点。');
      field('end').value=String(position);
    } catch(e) {
      cursorError=e.message;
      render();
      field('validation').scrollIntoView({block:'nearest'});
    }
  });
  field('cancel').onclick=()=>{formKey='';error='';render();field('begin').focus();};
  field('end').oninput=()=>{++endEdit;cursorError='';render();};
  field('name').oninput=render;
  async function archive(end,name) {
    accept(await request('archiveOrigin',{end,name}));
    formKey='';
    if(current()?.marker) {notice='循环标记已创建，请保存 Nuendo 工程。';noticeScope=scope();}
  }
  field('quickArchive').onclick=()=>action(async()=>{
    const item=skills.find(s=>s.id===skillId);
    if(!item) throw Error('请选择当前技能。');
    const id=recordId||crypto.randomUUID();
    try {
      accept(await request('archiveLocators',{record:id,skill:item.id,title:item.title||String(item.id)}));
      chooseRecord(id);
      if(current()?.marker) {notice='循环标记已创建，请保存 Nuendo 工程。';noticeScope=scope();}
    } catch(e) {
      quickScope=scope();quickError=e.message;render();
      field('archiveError').scrollIntoView({block:'nearest'});
    }
  },'正在创建循环标记…');
  field('commit').onclick=()=>action(()=>archive(field('end').valueAsNumber,field('name').value.trim()),'正在创建循环标记…');
  field('loop').onclick=()=>action(async()=>accept(await request('loop')),'正在开启循环试听…');
  field('stopLoop').onclick=()=>action(async()=>accept(await request('stopLoop',{record:status.loopRecord})),'正在停止循环试听…');
  field('markerPick').onchange=render;
  field('repairBind').onclick=()=>action(async()=>{
    const m=data.markers.find(v=>keyOf(v)===field('markerPick').value);
    if(!m) throw Error('请重新选择循环标记。');
    accept(await request('repairMarker',{track:m.track,markerId:m.id,trackTitle:m.title,name:m.name}));
  });
  field('retry').onclick=()=>action(async()=>accept(await request('archiveOrigin')));
  field('keep').onclick=()=>action(async()=>accept(await request('cancelCreate')));
  function poll(){
    if(busy||polling||!visible())return;
    polling=true;
    pending=pending.then(async()=>{
      try{await refresh();}catch(e){pollError=e.message;libraryAt=0;}
      finally{polling=false;render();}
    });
  }
  let pollTimer;
  function syncPolling() {
    if (!visible()) {
      picker.close();
      clearInterval(pollTimer);
      pollTimer = null;
    } else if (!pollTimer) {
      pollTimer = setInterval(poll,650);
      poll();
    }
  }
  const visibilityObserver = new MutationObserver(syncPolling);
  for (const element of [card, document.getElementById('tabp-tools')]) {
    visibilityObserver.observe(element, {attributes:true, attributeFilter:['class']});
  }
  document.addEventListener('visibilitychange',syncPolling);
  render();syncPolling();
})();
