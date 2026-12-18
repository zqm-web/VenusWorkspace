// ── Stability definitions ────────────────────────────────────────────────────
const STAB = {
  Z: { label:'零RVA',    cls:'z', tip:'字符串路由，跨版本稳定' },
  G: { label:'GCommand', cls:'g', tip:'原生指令路由，基本稳定' },
  O: { label:'偏移',     cls:'o', tip:'硬编码字段偏移，Nuendo升级需迁移' },
  R: { label:'RVA',      cls:'r', tip:'硬编码函数地址，最脆弱，升级必迁' },
  H: { label:'ADR HTTP', cls:'h', tip:'独立ADR HTTP服务，与Nuendo版本解耦' },
  C: { label:'Entry C',  cls:'c', tip:'CmClass路径，降低但不消除硬编码' },
  D: { label:'诊断',     cls:'d', tip:'内部调试工具，不用于生产' },
};

// ── Capability data ──────────────────────────────────────────────────────────
// params: null = 无参数 | [{k, l, t, d, opts}] = 参数列表
//   k=key, l=label, t=type(text|number|select|textarea), d=default, opts=[...]
//   特殊: t='textarea' + k='__json' → 整体JSON输入
const CAPS = [
  // === 传输控制 ===
  { cat:'传输', icon:'&#127919;', col:'#1a2a4a',
    name:'Play',            sub:'开始播放',                           stab:'Z', params: null },
  { cat:'传输', icon:'&#127919;', col:'#1a2a4a',
    name:'Stop',            sub:'停止播放',                           stab:'Z', params: null },
  { cat:'传输', icon:'&#127919;', col:'#1a2a4a',
    name:'Seek',            sub:'跳转到指定位置（秒）',                stab:'Z',
    params:[{k:'position', l:'位置 (秒)', t:'number', d:'0.0'}] },
  { cat:'传输', icon:'&#127919;', col:'#1a2a4a',
    name:'Get Play State',  sub:'获取播放状态（播放中/暂停）',         stab:'Z', params: null },
  { cat:'传输', icon:'&#127919;', col:'#1a2a4a',
    name:'Get Position',    sub:'获取当前时间轴位置',                  stab:'Z', params: null },
  { cat:'传输', icon:'&#127919;', col:'#1a2a4a',
    name:'Transport Info',  sub:'完整传输与工程基础信息',               stab:'Z', params: null },

  // === 轨道 ===
  { cat:'轨道', icon:'&#128203;', col:'#2a1a4a',
    name:'Track List',      sub:'获取所有轨道列表（名称/类型/选中状态）', stab:'Z', params: null },
  { cat:'轨道', icon:'&#128203;', col:'#2a1a4a',
    name:'Project Snapshot',sub:'获取最新工程结构（所有轨道名称/类型 + 每轨所有 Event 位置/名称/长度）。执行任何操作后调用此工具验证结果。', stab:'Z', params: null },
  { cat:'轨道', icon:'&#128203;', col:'#2a1a4a',
    name:'Selection Info',  sub:'获取当前选中 Audio Event 信息',       stab:'Z', params: null },
  { cat:'轨道', icon:'&#128203;', col:'#2a1a4a',
    name:'Create Track',    sub:'创建新轨道',                         stab:'Z',
    params:[
      {k:'type',  l:'类型',       t:'select', opts:['midi','audio','instrument','fx'], d:'midi'},
      {k:'name',  l:'名称',       t:'text',   d:'New Track'},
      {k:'count', l:'数量',       t:'number', d:'1'},
    ]},
  { cat:'轨道', icon:'&#128203;', col:'#2a1a4a',
    name:'Track Select',    sub:'按索引选择轨道',                      stab:'Z',
    params:[{k:'index', l:'轨道索引 (0-based)', t:'number', d:'0'}] },
  { cat:'轨道', icon:'&#128203;', col:'#2a1a4a',
    name:'Select And Seek Event', sub:'选中指定 Event 并将光标跳转到其起始位置', stab:'Z',
    params:[
      {k:'track_index', l:'轨道序号 (0-based)', t:'number', d:'0'},
      {k:'event_index', l:'Event 序号 (0-based)', t:'number', d:'0'},
    ]},

  // === MIDI ===
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Get Tempo',       sub:'获取项目 BPM',                       stab:'Z', params: null },
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Set Tempo',       sub:'设置项目 BPM',                       stab:'Z',
    params:[{k:'bpm', l:'BPM (20-300)', t:'number', d:'120'}] },
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Get MIDI Notes',  sub:'读取当前 Part 所有 MIDI 音符',        stab:'Z', params: null },
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Insert MIDI Note',sub:'插入单个 MIDI 音符',                  stab:'Z',
    params:[
      {k:'pitch',    l:'音高 (0-127)',  t:'number', d:'60'},
      {k:'velocity', l:'力度 (0-127)',  t:'number', d:'100'},
      {k:'position', l:'位置 (秒)',     t:'number', d:'0.0'},
      {k:'length',   l:'长度 (秒)',     t:'number', d:'0.5'},
      {k:'channel',  l:'通道 (0-15)',   t:'number', d:'0'},
    ]},
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Clear MIDI Notes',sub:'清空 Part 内所有音符',                stab:'Z', params: null },
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Delete MIDI Note',sub:'删除指定音符（-1=任意）',             stab:'Z',
    params:[
      {k:'pitch',    l:'音高 (-1=任意)',   t:'number', d:'-1'},
      {k:'position', l:'位置 (秒,-1=任意)',t:'number', d:'-1'},
    ]},
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Create MIDI Part',sub:'在选中轨道创建 MIDI Part',            stab:'Z',
    params:[
      {k:'start_pos', l:'起始位置 (秒)', t:'number', d:'0'},
      {k:'length',    l:'长度 (秒)',      t:'number', d:'8'},
    ]},
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Get MIDI CC',     sub:'读取 Part 内 CC 控制器事件',          stab:'Z', params: null },
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Insert MIDI CC',  sub:'插入 CC 控制器事件',                  stab:'Z',
    params:[
      {k:'cc_number', l:'CC 编号 (0-127)', t:'number', d:'1'},
      {k:'cc_value',  l:'值 (0-127)',       t:'number', d:'64'},
      {k:'position',  l:'位置 (秒)',        t:'number', d:'0'},
    ]},
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Insert Pitchbend',sub:'插入 PitchBend 事件',                 stab:'Z',
    params:[
      {k:'value',    l:'值 (-1.0 ~ 1.0)', t:'number', d:'0.0'},
      {k:'position', l:'位置 (秒)',        t:'number', d:'0'},
    ]},
  { cat:'MIDI', icon:'&#127925;', col:'#1a3a2a',
    name:'Import MIDI File',sub:'导入 MIDI 文件（GCommand + 对话框自动化）', stab:'G',
    params:[{k:'file_path', l:'文件路径', t:'text', d:'D:\\file.mid'}] },

  // === 混音器 ===
  { cat:'混音器', icon:'&#127514;', col:'#1a3a1a',
    name:'Mixer Snapshot',       sub:'全量混音器快照（音量/静音/独奏/监听）',     stab:'O', params: null },
  { cat:'混音器', icon:'&#127514;', col:'#1a3a1a',
    name:'Set Mixer Volume',     sub:'设置通道音量（IDolbyEditTransaction 事务安全）', stab:'O',
    params:[
      {k:'trackIndex', l:'轨道索引', t:'number', d:'0'},
      {k:'volume',     l:'音量 (0.0~1.0)', t:'number', d:'1.0'},
      {k:'paramType',  l:'参数类型', t:'select', opts:['volume','pan'], d:'volume'},
    ]},
  { cat:'混音器', icon:'&#127514;', col:'#1a3a1a',
    name:'Get Mixer Channel Info',sub:'读取通道名称/displayName/Label/Config', stab:'O', params: null },

  // === 标记 ===
  { cat:'标记', icon:'&#128278;', col:'#3a2a1a',
    name:'List Markers',      sub:'列出所有标记点（名称/位置/类型/ID）',      stab:'H', params: null },
  { cat:'标记', icon:'&#128278;', col:'#3a2a1a',
    name:'Add Named Marker',  sub:'在指定位置添加命名标记（ADR HTTP）',        stab:'H',
    params:[
      {k:'position', l:'位置 (秒)', t:'number', d:'0'},
      {k:'name',     l:'标记名称',   t:'text',   d:'Marker 1'},
    ]},
  { cat:'标记', icon:'&#128278;', col:'#3a2a1a',
    name:'Delete Marker',     sub:'按 ID 删除标记（ADR HTTP）',               stab:'H',
    params:[{k:'id', l:'标记 ID', t:'number', d:'1'}] },
  { cat:'标记', icon:'&#128278;', col:'#3a2a1a',
    name:'Update Marker',     sub:'更新标记位置/名称（ADR HTTP）',             stab:'H',
    params:[
      {k:'id',       l:'标记 ID',    t:'number', d:'1'},
      {k:'position', l:'新位置 (秒)', t:'number', d:'0'},
      {k:'name',     l:'新名称',      t:'text',   d:''},
    ]},
  { cat:'标记', icon:'&#128278;', col:'#3a2a1a',
    name:'List Marker Tracks',sub:'列出标记轨道（ADR HTTP）',                  stab:'H', params: null },
  { cat:'标记', icon:'&#128278;', col:'#3a2a1a',
    name:'Insert Marker',     sub:'在当前光标位置插入标记',                    stab:'Z',
    params:[
      {k:'position', l:'位置 (秒,留空=当前)', t:'number', d:''},
      {k:'name',     l:'标记名称',             t:'text',   d:''},
    ]},

  // === 事件操作 ===
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Event Control',    sub:'事件列表/属性读取（action:1=列表）',          stab:'Z',
    params:[
      {k:'action',     l:'动作 (1=列表)', t:'number', d:'1'},
      {k:'trackIndex', l:'轨道索引',       t:'number', d:'0'},
    ]},
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Event Info',       sub:'获取指定事件详细属性',                        stab:'Z',
    params:[
      {k:'trackIndex', l:'轨道索引', t:'number', d:'0'},
      {k:'eventIndex', l:'事件索引', t:'number', d:'0'},
    ]},
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Move Event',       sub:'移动事件到光标位置（原子操作）',               stab:'G',
    params:[{k:'clipPtr', l:'事件 clipPtr (十六进制)', t:'text', d:'0x0'}] },
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Delete Event',     sub:'删除指定事件（原子操作）',                    stab:'G',
    params:[{k:'clipPtr', l:'事件 clipPtr (十六进制)', t:'text', d:'0x0'}] },
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Split Event',      sub:'在光标处分割事件（原子操作）',                stab:'G',
    params:[{k:'clipPtr', l:'事件 clipPtr (十六进制)', t:'text', d:'0x0'}] },
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Duplicate Event',  sub:'复制事件（原子操作）',                        stab:'G',
    params:[{k:'clipPtr', l:'事件 clipPtr (十六进制)', t:'text', d:'0x0'}] },
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Set Volume Curve', sub:'设置音量包络曲线',                            stab:'R',
    params:[{k:'__json', l:'JSON 参数', t:'textarea',
      d:'{"trackIndex":0,"eventIndex":0,"ramp":{"startPos":0,"endPos":1,"startVol":1,"endVol":0.5}}'}] },
  { cat:'事件', icon:'&#127911;', col:'#2a2a1a',
    name:'Remove Volume Curve', sub:'移除音量包络曲线（GCommand）',             stab:'G', params: null },

  // === 插件 ===
  { cat:'插件', icon:'&#128268;', col:'#2a1a3a',
    name:'Plugin List',      sub:'枚举通道 Insert/Send 插件列表',               stab:'O', params: null },
  { cat:'插件', icon:'&#128268;', col:'#2a1a3a',
    name:'Get Plugin Params',sub:'读取插件所有参数（名称/归一化值）',            stab:'O',
    params:[
      {k:'trackIndex', l:'轨道索引', t:'number', d:'0'},
      {k:'slotIndex',  l:'槽位索引', t:'number', d:'0'},
    ]},
  { cat:'插件', icon:'&#128268;', col:'#2a1a3a',
    name:'Set Plugin Param', sub:'写入插件参数值（注意 save 路径风险）',         stab:'O',
    params:[
      {k:'trackIndex', l:'轨道索引',      t:'number', d:'0'},
      {k:'slotIndex',  l:'槽位索引',      t:'number', d:'0'},
      {k:'paramId',    l:'参数 ID',        t:'number', d:'0'},
      {k:'normValue',  l:'归一化值 (0~1)', t:'number', d:'1.0'},
    ]},

  // === 导出 ===
  { cat:'导出', icon:'&#128228;', col:'#1a2a3a',
    name:'Get Export Config',sub:'读取当前导出配置',                            stab:'O', params: null },
  { cat:'导出', icon:'&#128228;', col:'#1a2a3a',
    name:'Get Export Buses', sub:'枚举输出总线列表',                            stab:'O', params: null },
  { cat:'导出', icon:'&#128228;', col:'#1a2a3a',
    name:'Get Export Status',sub:'查询导出进度',                               stab:'O', params: null },
  { cat:'导出', icon:'&#128228;', col:'#1a2a3a',
    name:'Perform Export',   sub:'触发音频导出（GCommand）',                    stab:'G', params: null },
  { cat:'导出', icon:'&#128228;', col:'#1a2a3a',
    name:'Set Export Config',sub:'写入导出参数',                               stab:'O',
    params:[{k:'__json', l:'JSON 参数', t:'textarea',
      d:'{"format":"wav","sampleRate":48000,"bitDepth":24}'}] },
  { cat:'导出', icon:'&#128228;', col:'#1a2a3a',
    name:'Set Export Bus',   sub:'选择输出总线',                               stab:'O',
    params:[{k:'busIndex', l:'总线索引', t:'number', d:'0'}] },

  // === 工程 ===
  { cat:'工程', icon:'&#128193;', col:'#1a3a3a',
    name:'Create Project',   sub:'⚠️ 破坏性：创建新空工程（会关闭当前工程）',  stab:'R',
    params:[{k:'path', l:'工程目录路径', t:'text', d:'D:\\Projects\\NewProject'}] },
  { cat:'工程', icon:'&#128193;', col:'#1a3a3a',
    name:'Import Track Archive', sub:'导入轨道存档 XML（路径必须用反斜杠）',   stab:'R',
    params:[
      {k:'xml_path',   l:'XML 路径 (反斜杠)', t:'text', d:'D:\\archive.xml'},
      {k:'copy_media', l:'复制媒体到工程',    t:'select', opts:['true','false'], d:'true'},
    ]},

  // === CmClass / 高级 ===
  { cat:'CmClass', icon:'&#128311;', col:'#1a1a3a',
    name:'Create Object',    sub:'创建 CmClass 对象（如 MRangeMarkerEvent）', stab:'C',
    params:[{k:'__json', l:'JSON 参数', t:'textarea',
      d:'{\n  "className":"MRangeMarkerEvent",\n  "mount":"auto",\n  "name":"Marker 1",\n  "position":0.0,\n  "length":4.0\n}'}] },
  { cat:'CmClass', icon:'&#128311;', col:'#1a1a3a',
    name:'Call Service',     sub:'通用服务方法调用（ServiceCallRegistry）',    stab:'O',
    params:[{k:'__json', l:'JSON 参数', t:'textarea',
      d:'{\n  "iface":"IMixerAutomationMessenger",\n  "method":"hasProperty",\n  "args":["volume"]\n}'}] },

  // === 音频/视频 ===
  { cat:'媒体', icon:'&#127916;', col:'#2a1a2a',
    name:'Get Video Info',   sub:'获取视频元数据（编码/分辨率/帧率/时长）',    stab:'R', params: null },
  { cat:'媒体', icon:'&#127916;', col:'#2a1a2a',
    name:'Get Video Events', sub:'枚举视频事件（位置/长度/素材信息）',          stab:'O', params: null },
  { cat:'媒体', icon:'&#127916;', col:'#2a1a2a',
    name:'Read Audio Data',  sub:'读取 PCM 音频采样（AudioAccessor）',         stab:'Z',
    params:[
      {k:'trackIndex', l:'轨道索引', t:'number', d:'0'},
      {k:'eventIndex', l:'事件索引', t:'number', d:'0'},
    ]},
  { cat:'媒体', icon:'&#127916;', col:'#2a1a2a',
    name:'Show Spectrogram', sub:'打开频谱图窗口',                              stab:'R', params: null },

  // === 原生指令 ===
  { cat:'指令', icon:'&#9889;', col:'#2a1a1a',
    name:'Execute Command',  sub:'触发任意 Nuendo 内置指令（2000+，零RVA）',   stab:'Z',
    params:[
      {k:'category', l:'分类（如 Transport）', t:'text', d:'Transport'},
      {k:'command',  l:'指令（如 Start）',      t:'text', d:'Start'},
    ]},

  // === 诊断 ===
  { cat:'诊断', icon:'&#128295;', col:'#1a1a1a',
    name:'Health Check',        sub:'诊断所有 S/B/C 层依赖，报告失效偏移',     stab:'D', params: null },
  { cat:'诊断', icon:'&#128295;', col:'#1a1a1a',
    name:'Observe CmObject',    sub:'注册 IDependent 观察者到项目树',           stab:'D', params: null },
  { cat:'诊断', icon:'&#128295;', col:'#1a1a1a',
    name:'Poll CmObject',       sub:'轮询 CmObject 变化通知',                   stab:'D', params: null },
  { cat:'诊断', icon:'&#128295;', col:'#1a1a1a',
    name:'Interface Trace On',  sub:'开启 getService/QI 追踪日志',             stab:'D',
    params:[{k:'limit', l:'最大日志行数', t:'number', d:'200'}] },
  { cat:'诊断', icon:'&#128295;', col:'#1a1a1a',
    name:'Interface Trace Off', sub:'关闭 getService/QI 追踪日志',             stab:'D', params: null },
];
const CATS = ['全部', ...new Set(CAPS.map(c => c.cat))];

// ── Multi-provider config ─────────────────────────────────────────────────────
const PROVIDERS = [
  { id:'anthropic', name:'Anthropic Claude', type:'anthropic',
    endpoint:'https://api.anthropic.com/v1/messages',
    keyHint:'sk-ant-api03-...',
    models:['claude-sonnet-4-6','claude-opus-4-7','claude-haiku-4-5-20251001'],
    defaultModel:'claude-sonnet-4-6' },
  { id:'openai', name:'OpenAI', type:'openai',
    endpoint:'https://api.openai.com/v1/chat/completions',
    keyHint:'sk-...',
    models:['gpt-4o','gpt-4o-mini'],
    defaultModel:'gpt-4o' },
  { id:'gemini', name:'Google Gemini', type:'openai',
    endpoint:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    keyHint:'AIza...',
    models:['gemini-3.6-flash','gemini-3.5-flash-lite'],
    defaultModel:'gemini-3.6-flash' },
  { id:'custom', name:'自定义', type:'openai',
    endpoint:'', keyHint:'API Key (可为空)',
    models:[], defaultModel:'' },
];
function getPresetModel(prov) {
  const saved = panelSettings.getItem('venus_model_' + prov.id);
  return prov.models.includes(saved) ? saved : prov.defaultModel;
}
function getCurrentProvider() {
  const id = panelSettings.getItem('venus_provider') || 'anthropic';
  return PROVIDERS.find(p => p.id === id) || PROVIDERS[0];
}

// ── Category chips ────────────────────────────────────────────────────────────
function buildCatChips() {
  const row = document.getElementById('cat-chips');
  row.innerHTML = CATS.map(c =>
    `<div class="chip${c===activeCat?' on':''}" onclick="setCat('${c}')">${c}</div>`
  ).join('');
}

function setCat(cat) {
  activeCat = cat;
  buildCatChips();
  buildCapList();
}

// ── Capability list ───────────────────────────────────────────────────────────
function buildCapList() {
  const q = searchQuery.toLowerCase();
  const filtered = CAPS.filter(c => {
    if (activeCat !== '全部' && c.cat !== activeCat) return false;
    if (q && !c.name.toLowerCase().includes(q) && !c.sub.toLowerCase().includes(q)) return false;
    return true;
  });

  // Group by category preserving original order
  const groups = [];
  const seen = {};
  filtered.forEach(c => {
    if (!seen[c.cat]) { seen[c.cat] = []; groups.push(c.cat); }
    seen[c.cat].push(c);
  });

  const s = STAB;
  let html = '';
  groups.forEach(cat => {
    html += `<div class="sec">${cat}</div>`;
    seen[cat].forEach(cap => {
      const stab = s[cap.stab] || s.D;
      const sel = cap.name === selCapName ? ' sel' : '';
      html += `<div class="cap${sel}" id="cap-${CSS.escape(cap.name)}" onclick="selCapByName('${escHtml(cap.name)}')">
        <div class="cap-ic" style="background:${cap.col}">${cap.icon}</div>
        <div class="cap-info">
          <div class="cap-name">${escHtml(cap.name)}</div>
          <div class="cap-meta">
            <span class="cap-sub">${escHtml(cap.sub)}</span>
            <span class="stab ${stab.cls}" title="${stab.tip}">${stab.label}</span>
          </div>
        </div>
        <div class="cap-run" onclick="event.stopPropagation();runQE()">&#9654;</div>
      </div>`;
    });
  });

  if (!html) {
    html = '<div style="padding:16px;text-align:center;color:#444;font-size:11px">无匹配能力</div>';
  }
  document.getElementById('cap-list').innerHTML = html;
}

function filterCaps(q) {
  searchQuery = q;
  if (activeMode === 'nuendo') { renderNuendoCmds(); } else { buildCapList(); }
}

// ── Capability selection ──────────────────────────────────────────────────────
function selCapByName(name) {
  selCapMeta = null;   // clear Nuendo command meta
  selCapName = name;
  document.getElementById('qe-cap').textContent = name;

  // Highlight in list
  document.querySelectorAll('.cap').forEach(el => el.classList.remove('sel'));
  const el = document.getElementById('cap-' + CSS.escape(name));
  if (el) el.classList.add('sel');

  // Build param form
  const cap = CAPS.find(c => c.name === name);
  buildParamForm(cap);
}

// ── Param form ────────────────────────────────────────────────────────────────
function buildParamForm(cap) {
  const form = document.getElementById('param-form');
  if (!cap || !cap.params || cap.params.length === 0) {
    form.innerHTML = '<div class="param-row"><span class="no-param">无参数，直接点击执行</span></div>';
    form.classList.add('visible');
    return;
  }
  let html = '';
  cap.params.forEach(p => {
    if (p.t === 'textarea') {
      html += `<div class="param-row">
        <span class="param-label">${escHtml(p.l)}</span>
        <textarea class="param-ta" id="prm-${escHtml(p.k)}" rows="4">${p.d||''}</textarea>
      </div>`;
    } else if (p.t === 'select') {
      const opts = (p.opts||[]).map(o => `<option value="${o}"${o===p.d?' selected':''}>${o}</option>`).join('');
      html += `<div class="param-row">
        <span class="param-label">${escHtml(p.l)}</span>
        <select class="param-sel" id="prm-${escHtml(p.k)}">${opts}</select>
      </div>`;
    } else {
      html += `<div class="param-row">
        <span class="param-label">${escHtml(p.l)}</span>
        <input class="param-inp" id="prm-${escHtml(p.k)}" type="text" value="${p.d!=null?escHtml(String(p.d)):''}" placeholder="${p.d!=null?escHtml(String(p.d)):''}">
      </div>`;
    }
  });
  form.innerHTML = html;
  form.classList.add('visible');
}

function collectParams(cap) {
  if (!cap || !cap.params || cap.params.length === 0) return {};
  // __json = whole textarea is the JSON params object
  if (cap.params.length === 1 && cap.params[0].k === '__json') {
    const ta = document.getElementById('prm-__json');
    if (ta) {
      try { return JSON.parse(ta.value); } catch { return {}; }
    }
    return {};
  }
  const obj = {};
  cap.params.forEach(p => {
    const el = document.getElementById('prm-' + p.k);
    if (!el) return;
    const v = el.value.trim();
    if (v === '') return;
    if (p.t === 'number') {
      const n = parseFloat(v);
      if (!isNaN(n)) obj[p.k] = n;
    } else if (p.t === 'select') {
      obj[p.k] = v;
    } else {
      obj[p.k] = v;
    }
  });
  return obj;
}

// ── Quick execute ─────────────────────────────────────────────────────────────
async function runQE() {
  // Nuendo native command mode
  if (selCapMeta) {
    const resEl = document.getElementById('qe-result');
    const label = selCapMeta.category + ' › ' + selCapMeta.command;
    resEl.textContent = '⟳ ' + label + '...';
    resEl.className = 'qe-result pending';
    const res = await callIPC('Execute Command', selCapMeta);
    const txt = res == null ? 'null' : (typeof res === 'string' ? res : JSON.stringify(res));
    const isErr = !txt || txt.includes('"success":false') || txt.includes('"error"') || txt.includes('ipc_timeout');
    const short = txt.length > 200 ? txt.slice(0, 200) + '…' : txt;
    resEl.textContent = short;
    resEl.className = 'qe-result' + (isErr ? ' err' : '');
    addLog(label, txt);
    return;
  }

  const cap = CAPS.find(c => c.name === selCapName);
  const params = collectParams(cap);

  const resEl = document.getElementById('qe-result');
  resEl.textContent = '⟳ ' + selCapName + '...';
  resEl.className = 'qe-result pending';

  const res = await callIPC(selCapName, params);
  let txt;
  try { txt = (res == null) ? String(res) : (typeof res === 'string' ? res : (JSON.stringify(res) ?? 'null')); }
  catch(e) { txt = String(res); }
  const isErr = !txt || txt.includes('"success":false') || txt.includes('"error"') || txt.includes('ipc_timeout');
  const short = txt.length > 200 ? txt.slice(0, 200) + '…' : txt;
  resEl.textContent = short;
  resEl.className = 'qe-result' + (isErr ? ' err' : '');
  addLog(selCapName, txt);
}

