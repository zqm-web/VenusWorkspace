(function () {
  'use strict';
  const el = id => document.getElementById('marker-naming-' + id);
  const M = MarkerNaming;
  // The project layer owns the page's only host transport; this tool borrows it.
  const controller = new MarkerNamingController.Controller(callIPC, panelSettings, { hostTransport: VenusProject.host });
  const lock = typeof navigator.locks?.request === 'function'
    ? task => navigator.locks.request('venus-marker-naming', { mode: 'exclusive', ifAvailable: true }, acquired => {
      if (!acquired) throw new Error('operationBusy');
      return task();
    }) : null;
  const service = new MarkerNamingService.Service(controller, panelSettings, lock);
  function restoreSettings() {
    const saved = controller.settings(), defaults = globalThis.VenusMarkerNamingDefaults || {};
    el('app').value = saved.appId || defaults.appId || '';
    el('url').value = saved.documentUrl || defaults.documentUrl || '';
  }
  let settingsReady = !window.venusPanelSettings?.ready;
  if (settingsReady) restoreSettings();
  const messages = {
    invalidAppId: '应用配置中的 App ID 应以 cli_ 开头。', appSecretRequired: '请在「应用配置」中填写这台电脑首次连接所需的 App Secret。',
    appAuthenticationFailed: '飞书未接受这组应用凭证，请核对 App ID 和 App Secret。',
    invalidAppSecret: '应用密钥为空或格式不正确。', credentialSaveFailed: 'Windows 未能保存凭证，连接未完成。',
    invalidDocumentUrl: '请粘贴带工作表 sheet 参数的飞书表格链接。',
    feishuHttpError: '飞书请求未成功，返回信息不足以确定原因。',
    feishuApiError: '飞书拒绝了这次请求，请依据下方错误码核对接口要求。',
    feishuScopeRequired: '应用缺少本次接口所需的开放平台权限。请在飞书开放平台的“权限管理”中开通对应权限并发布应用，再重新连接。',
    feishuSessionExpired: '飞书登录已失效，请重新使用飞书账号登录。',
    feishuDocumentForbidden: '当前飞书账号没有这张表所需的访问权限。请使用能访问该表的账号登录，或请文档所有者为该账号开放权限。',
    feishuRateLimited: '飞书请求过于频繁，请稍后再试；正在进行的写入不会自动重发。',
    feishuServiceUnavailable: '飞书服务暂时不可用，请稍后再试；正在进行的写入不会自动重发。',
    invalidFeishuResponse: '飞书返回的数据无法识别，未继续操作。',
    invalidDocumentId: '链接中的表格或工作表 ID 缺失或无效。请从飞书当前工作表复制带 sheet 参数的完整链接。',
    sheetNotFound: '链接中的工作表不存在，或当前飞书账号无权读取。',
    headersNotUnique: '无法唯一识别“样本名称”和“样本数量”表头。',
    unsupportedCellValue: '表格中包含尚未支持的单元格数据，已停止读取。',
    invalidSheetDimensions: '飞书没有返回完整表格尺寸，未使用局部数据。',
    invalidSheetData: '飞书返回的表格数据不完整或格式异常。',
    sampleCountRequired: '“样本数量”必须填写正整数；空白不会按 1 处理。',
    tooManySamples: '单组样本数量不能超过 10000。',
    sampleNameRequired: '请在飞书填写样本名称；名称不能含控制字符或首尾空格。',
    sampleCountMismatch: '所选数量与飞书数量不同，请确认按本次选择命名。',
    sheetRequired: '请先连接并读取飞书需求。', markerTrackRequired: '请先读取标记轨道。',
    markerMissing: '所选标记已不存在，请刷新并检查关联。', rowMissing: '请选择一条需求。',
    invalidMarkers: 'Nuendo 返回的标记数据无法核对，请重新读取。', invalidMarkerId: '标记 ID 重复或无效。',
    invalidMarkerTracks: '未取得完整标记轨道数据。', invalidCycleMarker: '循环标记范围或名称无效。',
    markerRequestFailed: '无法读取 Nuendo 工程。请确认工程已经打开，且 ADR 接口可用。',
    ipc_timeout: '宿主响应超时，请检查 Nuendo 是否正处于弹窗或工程切换中。',
    cloudContextChanged: '工程在请求期间切换，请重新读取。', cloudAccountChanged: '飞书登录身份已改变，旧操作已停止。请重新登录并读取表格。',
    oauthLoginRequired: '请先使用飞书账号登录。', userLoginRequired: '请先使用飞书账号登录。',
    oauthLoginPending: '正在等待飞书授权，请在打开的浏览器中完成登录。',
    oauthScopeMissing: '此次授权缺少所需权限，请重新登录并完成授权；应用管理员可能需要先开通对应权限。',
    oauthAccountInvalid: '无法核实飞书登录账号，请重新登录。',
    oauthTokenRejected: '登录未完成，旧版连接程序没有提供具体失败原因。',
    oauthTokenResponseInvalid: '飞书响应格式无法识别，连接程序已记录诊断。',
    oauthTokenTypeInvalid: '飞书已返回令牌，但令牌类型校验失败，连接程序已记录诊断。',
    oauthTokenValueInvalid: '飞书已返回响应，但令牌字段校验失败，连接程序已记录诊断。',
    oauthTokenExpiryInvalid: '飞书已返回令牌，但有效期校验失败，连接程序已记录诊断。',
    oauthRefreshUnknown: '飞书登录续期未能确认，已停止操作，请重新登录。',
    oauthAuthorizationDenied: '你已取消或拒绝飞书授权；没有登录。',
    oauthCallbackTimeout: '等待飞书授权已超时。可再次点击登录，重新完成授权。',
    oauthCallbackUnavailable: '本机登录回调暂时不可用，请关闭重复登录窗口后重试。',
    oauthCallbackInvalid: '本次登录回调无法核实，请重新发起登录。',
    oauthAttemptChanged: '本次登录已取消或已被另一轮登录替换，请重新登录。',
    oauthBrowserFailed: '无法打开飞书登录页面，请检查系统默认浏览器后重试。',
    oauthCryptoUnavailable: '本机无法初始化安全登录，请重启面板后重试。',
    oauthLoginCancelled: '本次飞书登录已取消。',
    sessionStoreFailed: '本机未能保存飞书登录信息，请重试。', sessionStoreInvalid: '本机保存的飞书登录信息不可用，请重新登录。',
    sessionInUse: '另一个 Nuendo 实例正在使用此飞书登录，请先退出那个实例中的飞书账号。',
    hostContextChanged: '宿主操作上下文已改变，旧请求已停止。请重新连接或重新读取循环标记。',
    hostRequestUnknown: '宿主请求超时，执行结果尚未确认；不会自动重发，请检查未完成操作。',
    localToolRequestUnknown: '独立飞书工具响应超时，执行结果尚未确认；不会自动重发，请检查未完成操作。',
    invalidHostBridgeResponse: '当前连接组件未提供所需的宿主接口。请完成组件更新并重启 Nuendo。',
    nativeToolBridgeUpdateRequired: '当前 Nuendo 尚未载入独立工具连接接口，请完成此次组件更新并重启 Nuendo。',
    invalidLocalToolResponse: '独立飞书工具返回了无法识别的结果，请检查工具更新是否完整。',
    localToolNotFound: '缺少本机飞书工具。请从仓库根目录运行 pwsh -File VenusSKI/install_feishu_naming.ps1，再点「登录并读取」。',
    localToolNotInstalled: '缺少本机飞书工具。请从仓库根目录运行 pwsh -File VenusSKI/install_feishu_naming.ps1，再点「登录并读取」。',
    invalidLocalToolManifest: '独立工具的安装配置无效，请修复工具安装后重试。',
    localToolStartFailed: '独立飞书工具未能启动，请检查工具安装后重试。',
    localToolUnavailable: '独立飞书工具暂时不可用，请稍后重试。',
    localToolPipeFailed: '无法建立与独立飞书工具的本机连接，请重开面板后重试。',
    localToolContextChanged: '面板或工程已改变，独立工具请求已停止，请重新连接。',
    localToolUpdated: '连接已更新，当前操作已停止且不会自动重发。请重新连接，并检查未完成操作。',
    cloudRequestUnknown: '请求响应超时；执行结果未知，不会自动重发。请检查未完成操作。',
    httpRequestUnknown: '网络响应中断；执行结果未知，不会自动重发。请检查未完成操作。',
    operationBusy: '已有操作正在进行，可能来自另一个面板。', invalidCloudRequest: '连接组件不可用或请求无效。',
    cloudRouteNotAllowed: '这类请求未开放。', sheetTooLarge: '表格超过本工具的完整读取上限，未载入部分结果。',
    readBeforeNaming: '请先读取需求和循环标记。', duplicateAssignment: '同一个循环标记不能分配给两种音效。',
    invalidMergeMetadata: '飞书返回的合并单元格范围无法核对，已停止操作。',
    sheetChanged: '表格在操作期间发生变化，请重新核对需求。',
    documentChanged: '当前表格与关联记录不一致，已停止操作。',
    markerStateChanged: '循环标记已变化，已停止本次操作。请检查未完成操作。',
    markerPreconditionFailed: 'Nuendo 在写入前发生了变化，已拒绝旧操作。',
    projectChanged: '当前工程与关联时不同，请切回原工程或重新选择。',
    projectChangedDuringRead: '读取期间工程发生变化，请重新读取。',
    exclusiveStorageUnavailable: '当前浏览器无法保护跨面板操作，已禁用写入。请更新 WebView2 后重开面板。',
    stateNotPersisted: '本机未能保存操作记录，已停止写入。', invalidSavedState: '本机关联记录损坏，未尝试覆盖数据。',
    hostPreconditionRequired: '宿主没有返回条件写入凭据，已停止写入。',
  };
  function errorText(error) {
    const code = typeof error === 'string' ? error : error?.message;
    let message = messages[code] || '操作未完成：' + code;
    const exchange = /^oauthExchangeHttp([1-5][0-9]{2})Api([0-9]{1,8})$/.exec(code || '');
    if (exchange) message = '飞书授权码兑换未完成（HTTP ' + exchange[1] + '；飞书代码 ' + exchange[2] + '）。连接程序已记录诊断，请勿反复登录。';
    if (code === 'feishuScopeRequired' && Array.isArray(error?.requiredScopes)) {
      if (error.requiredScopes.includes('wiki:node:read')) {
        message = '应用凭证有效，但尚未开通知识库读取权限。请在飞书开放平台“权限管理”中开通 wiki:node:read，发布应用后重新连接。知识库权限只需满足其中一种，不必全部开通。';
      } else {
        const scopes = error.requiredScopes.filter(scope => ['wiki:wiki', 'wiki:wiki:readonly',
          'sheets:spreadsheet', 'sheets:spreadsheet:readonly', 'sheets:spreadsheet:read', 'sheets:spreadsheet:write'].includes(scope));
        if (scopes.length) message += ' 本次接口可接受的权限之一：' + scopes.join('、') + '。';
      }
    }
    const details = [];
    if (Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599) details.push('HTTP ' + error.status);
    if (Number.isSafeInteger(error?.apiCode)) details.push('飞书代码 ' + error.apiCode);
    return message + (details.length ? '（' + details.join('；') + '）' : '');
  }


  let busy=false, selectedRow=null, selectedKeys=[], acceptedCount=false, reading=null, loginTimer=null, selectionTimer=null, restored=false, mode=false;
  let pendingSelectionRead=false, fullSelectionRead=false;
  const row = () => controller.sheet?.rows.find(item=>item.row===selectedRow);
  const original = createSheetNaming(controller, number => {
    selectedRow=number;acceptedCount=false;renderDetails();controls();
    if(number !== null)status('在右侧工程状态中选择对应循环标记。');
  }, () => !busy, errorText);
  const active = () => original.visible();
  function status(text,error=false){el('status').textContent=text;el('status').classList.toggle('error',error);}
  function records(){return row()&&controller.context?service.records(row()):[];}
  function preview(){return row()&&selectedKeys.length&&controller.context?service.preview(row(),selectedKeys):[];}
  function controls(){
    const waiting=controller.cloud.loginPending,disabled=busy||waiting;
    for(const control of original.card.querySelectorAll('button,input'))control.disabled=disabled;
    el('cancel-login').hidden=!waiting;el('cancel-login').disabled=!waiting;
    if(disabled)return;
    el('logout').disabled=!controller.cloud.connected;
    let plan=[];try{plan=preview();}catch(_){}
    const mismatch=row()&&String(row().count??'').trim()&&Number(row().count)!==selectedKeys.length;
    const saved=records(),done=plan.length&&plan.every(target=>saved.some(link=>M.key(link.target)===M.key(target)&&link.status==='named'&&link.target.description===target.description)&&controller.context.cycles.find(marker=>M.key(marker)===M.key(target))?.description===target.description);
    el('execute').disabled=!!reading||!plan.length||!!mismatch&&!acceptedCount||!!done;
    el('execute').textContent=done?'所选标记已命名并关联':'命名并关联'+(plan.length?' · '+plan.length+' 个标记':'');
    el('retry').disabled=!saved.some(link=>link.status!=='named');
  }
  function connectionView(){
    el('account').textContent=controller.cloud.connected?'已连接 · '+controller.cloud.account.name:'连接飞书需求表';
    el('connect').textContent=controller.cloud.connected?'读取这张表':'登录并读取';
  }
  async function action(task){
    if(busy)return;busy=true;controls();
    try{if(reading)await reading;await task();}catch(error){
      if (['invalidAppId','appSecretRequired','invalidAppSecret','appAuthenticationFailed'].includes(error.message)) {
        el('settings').open=true;
        el('app').closest('details').open=true;
      }
      status(errorText(error),true);
    }
    finally{busy=false;render();if(pendingSelectionRead)requestSelectionRead(true);}
  }
  function renderDetails(){
    const item = row();
    const mismatch = item && selectedKeys.length && String(item.count ?? '').trim() &&
      Number(item.count) !== selectedKeys.length;
    el('quantity').hidden = !mismatch;
    el('count-ack').checked = acceptedCount;
    el('quantity-text').textContent = mismatch ? '飞书数量 '+item.count+'，按本次选中的 '+selectedKeys.length+' 个样本命名' : '';
    el('retry').hidden = !records().some(link => link.status !== 'named');
  }
  function render(){original.mount();connectionView();renderDetails();controls();}
  async function readMarkers(selectionOnly=false){
    if(reading)return reading;
    reading=(async()=>{await controller.readMarkers(selectionOnly);const keys=controller.context.cycles.filter(marker=>marker.selected===true).map(M.key);
      if(!M.equal([...keys].sort(),[...selectedKeys].sort()))acceptedCount=false;
      selectedKeys=keys;
    })();
    try{await reading;}finally{reading=null;}
  }
  async function load(){
    const before=controller.sheet,old=row();await controller.loadSheet(el('url').value.trim(),{optionalCount:true});
    if(!before||!M.equal(before.doc,controller.sheet.doc)||!controller.sheet.rows.some(item=>item.row===selectedRow&&item.name===old?.name))selectedRow=null;
    await readMarkers();await refreshProjectPanel();
    el('settings').open=false;status('选择飞书名称，再在右侧选择对应循环标记。');
  }
  function pollLogin(){
    clearTimeout(loginTimer);if(!controller.cloud.loginPending)return;
    loginTimer=setTimeout(async()=>{if(busy){pollLogin();return;}await action(async()=>{const result=await controller.authStatus();if(result.connected)await load();});pollLogin();},1000);
  }
  async function connect(interactive){
    let secret=el('secret').value;el('secret').value='';
    if(controller.cloud.connected&&controller.cloud.appId===el('app').value.trim()&&!secret){await load();return;}
    status('正在连接飞书…');let result;
    try{result=await controller.connect(el('app').value.trim(),secret,el('url').value.trim());}finally{secret='';}
    if(result.connected){await load();return;}
    el('settings').open=true;
    if(interactive){result=await controller.login();if(result.connected)await load();else{status('请在飞书授权页面完成登录。');pollLogin();}}
    else status('点击“登录并读取”连接飞书。');
  }
  function requestSelectionRead(selectionOnly=false){
    if(!active())return;
    pendingSelectionRead=true;fullSelectionRead ||= !selectionOnly;
    if(busy||selectionTimer||reading)return;
    selectionTimer=setTimeout(async()=>{
      selectionTimer=null;if(busy)return;
      pendingSelectionRead=false;const full=fullSelectionRead;fullSelectionRead=false;
      try{
        await VenusProject.selectionSettled();await readMarkers(!full);
        renderDetails();controls();
      }catch(error){if(!pendingSelectionRead){controller.context=null;selectedKeys=[];status(errorText(error),true);render();}}
      finally{if(pendingSelectionRead)requestSelectionRead(true);}
    },0);
  }
  el('connect').addEventListener('click',()=>action(()=>connect(true)));
  el('cancel-login').addEventListener('click',async()=>{clearTimeout(loginTimer);try{await controller.cancelLogin();status('登录已取消。');}catch(error){status(errorText(error),true);}render();});
  el('logout').addEventListener('click',()=>action(async()=>{await controller.disconnect();selectedRow=null;status('已退出飞书。');}));
  el('count-ack').addEventListener('change',()=>{acceptedCount=el('count-ack').checked;controls();});
  el('url').addEventListener('input',()=>{controller.sheet=null;selectedRow=null;render();});
  el('execute').addEventListener('click',()=>action(async()=>{
    if(original.visible() && !await original.confirm()){status('样本选择已变化，请核对名称再命名。');return;}
    const expected=[...selectedKeys].sort();
    await VenusProject.selectionSettled();await readMarkers(true);
    if(!M.equal(expected,[...selectedKeys].sort())){status('所选标记已变化，请核对预览后再命名。');return;}
    status('正在命名所选循环标记…');
    const results=await service.execute(selectedRow,selectedKeys,acceptedCount),failed=results.filter(result=>result.status!=='named');
    await refreshProjectPanel();
    status(failed.length?'已完成 '+(results.length-failed.length)+' 个，另有 '+failed.length+' 个未完成，可单独重试。':'已命名并关联 '+results.length+' 个标记。',!!failed.length);
  }));
  el('retry').addEventListener('click',()=>action(async()=>{if(original.visible() && !await original.confirm())return;const results=await service.retry(selectedRow);await refreshProjectPanel();const failed=results.filter(result=>result.status!=='named');status(failed.length?'仍有 '+failed.length+' 个标记未完成。':'未完成的标记已补齐。',!!failed.length);}));
  const projectWindow = workspaceProject ? parent : window;
  const watchHolder = workspaceProject ? {} : 'marker-naming';
  const selectionChanged = event => requestSelectionRead(event.detail?.selectionOnly === true);
  projectWindow.addEventListener('project-selection-changed', selectionChanged);
  window.addEventListener('focus',()=>requestSelectionRead(false));
  function onVisibility(){
    original.mount();
    const next=active();
    // The project panel looks the same on every page; this tool only keeps it open and current while shown.
    if(mode!==next){
      mode=next;
      if(mode){
        VenusProject.watch(watchHolder);
        const panel=projectWindow.document.getElementById('proj-sidebar');
        if(panel && !panel.classList.contains('open')) projectWindow.toggleProjPanel();
      } else VenusProject.unwatch(watchHolder);
    }
    if(!next||restored||!settingsReady)return;restored=true;
    if(el('app').value.trim()&&el('url').value.trim())action(()=>connect(false));
    else {
      el('settings').open=true;
      if(!el('app').value.trim()) el('app').closest('details').open=true;
    }
  }
  const observer=new MutationObserver(onVisibility);
  observer.observe(original.card,{attributes:true,attributeFilter:['class']});
  observer.observe(document.getElementById('tabp-tools'),{attributes:true,attributeFilter:['class']});
  if(!settingsReady) window.venusPanelSettings.ready.then(()=>{
    settingsReady=true;
    if(!el('app').value && !el('url').value) restoreSettings();
    onVisibility();
  });
  window.addEventListener('pagehide',()=>{
    clearTimeout(loginTimer);clearTimeout(selectionTimer);observer.disconnect();
    projectWindow.removeEventListener('project-selection-changed',selectionChanged);
    VenusProject.unwatch(watchHolder);
  });
  render();onVisibility();
})();
