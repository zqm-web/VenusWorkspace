// ple.js — PLE Tab UI (table-based, matching Nuendo PLE layout)
// Depends on: ple_schema.js, ple_composer.js, core.js

// ── State ─────────────────────────────────────────────────────────────────────
let _pleFilters   = [];  // [{openBracket, target, op, value, channel, closeBracket, logic}]
let _pleActions   = [];  // [{type, function, value, value2}]
let _pleSelFilter = -1;
let _pleSelAction = -1;
let _pleCmdOpen   = true;

// ── Tab show hook ─────────────────────────────────────────────────────────────
function pleOnTabShow() {
    _pleRenderCmdSlots();
    _pleRenderFilterTable();
    _pleRenderActionTable();
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function _mkTd() { return document.createElement('td'); }

// _mkSel: stopPropagation on click so the parent tr.onclick never fires
// when the user opens/closes the dropdown.
function _mkSel(opts, selectedVal) {
    const sel = document.createElement('select');
    sel.onclick = e => e.stopPropagation();
    opts.forEach(([v, l]) => {
        const o = document.createElement('option');
        o.value = v; o.textContent = l;
        if (String(v) === String(selectedVal)) o.selected = true;
        sel.appendChild(o);
    });
    return sel;
}

function _mkInp(type, value, placeholder) {
    const inp = document.createElement('input');
    inp.type = type; inp.value = value || ''; inp.placeholder = placeholder || '';
    inp.onclick = e => e.stopPropagation(); // prevent row selection
    return inp;
}

// Update row selection highlight without rebuilding the table
function _pleUpdateFilterSel(tbody, idx) {
    _pleSelFilter = idx;
    tbody.querySelectorAll('tr').forEach((r, i) => r.classList.toggle('ple-sel', i === idx));
}
function _pleUpdateActionSel(tbody, idx) {
    _pleSelAction = idx;
    tbody.querySelectorAll('tr').forEach((r, i) => r.classList.toggle('ple-sel', i === idx));
}

// ── Filter data ───────────────────────────────────────────────────────────────
const _PLE_TARGETS = [
    ['mediaType',     '媒体类型为'],
    ['containerType', '容器类型是'],
    ['flags',         '属性'],
    ['name',          '名称'],
    ['color',         '颜色'],
    ['outputName',    '输出通道名称'],
    ['length',        '长度'],
    ['position',      '位置'],
];

const _PLE_OPS = {
    mediaType:     [['equals','等于'],['notEquals','不等于'],['allTypes','所有类型']],
    containerType: [['equals','等于']],
    flags:         [['propertyIsSet','属性已设置'],['propertyNotSet','属性未设置'],['notSet','未设置']],
    name:          [['contains','包含'],['equals','等于'],['notContains','不包含']],
    color:         [['equals','等于'],['contains','包含'],['notContains','不包含']],
    outputName:    [['contains','包含'],['equals','等于']],
    length:        [['lessThan','小于'],['greaterThan','大于'],['equals','等于'],
                    ['insideRange','范围内'],['outsideRange','范围外']],
    position:      [['insideCycle','循环里'],['beforeCursor','光标之前'],['afterCursor','光标以后'],
                    ['insideSelectedMarker','选定标记里'],['outsideCycle','循环外'],
                    ['exactlyMatchCycle','严格匹配循环']],
};

const _PLE_VAL1_OPTS = {
    mediaType:     [['audio','音频'],['midi','MIDI'],['automation','自动化'],['marker','标记'],
                    ['tempo','速度'],['timeSignature','拍号'],['video','视频'],
                    ['group','编组'],['fx','效果'],['vca','VCA']],
    containerType: [['event','事件'],['track','轨道'],['part','分段'],['folder','文件夹']],
    flags:         [['selected','被选定'],['muted','静音'],['empty','为空'],['hidden','隐藏'],
                    ['disabled','被禁用'],['hasTrackVersions','有轨道版本'],
                    ['followsChordTrack','跟随和弦轨'],['parentSelected','上层被选中'],
                    ['hasNoteExpression','NoteExp里'],['validVST3','有效VST3']],
};

// ── Filter table ──────────────────────────────────────────────────────────────
function _pleRenderFilterTable() {
    const tbody = document.getElementById('ple-filter-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (_pleFilters.length === 0) {
        const tr = document.createElement('tr');
        tr.className = 'ple-empty-row';
        tr.innerHTML = '<td colspan="7">点击"插入"添加过滤条件</td>';
        tbody.appendChild(tr);
        return;
    }

    _pleFilters.forEach((f, idx) => {
        const tr = document.createElement('tr');
        if (idx === _pleSelFilter) tr.classList.add('ple-sel');

        // Row click: only update selection, never rebuild
        tr.onclick = e => {
            if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
            _pleUpdateFilterSel(tbody, idx);
        };

        // ── ( bracket ──
        const tdO = _mkTd();
        tdO.className = 'ple-brk-cell ' + (f.openBracket ? 'ple-brk-on' : 'ple-brk-off');
        tdO.textContent = '('; tdO.title = '点击切换开括号';
        tdO.onclick = e => {
            e.stopPropagation();
            f.openBracket = !f.openBracket;
            tdO.className = 'ple-brk-cell ' + (f.openBracket ? 'ple-brk-on' : 'ple-brk-off');
        };
        tr.appendChild(tdO);

        // ── Filter target ──
        const tdTgt = _mkTd();
        const selTgt = _mkSel(_PLE_TARGETS, f.target);
        selTgt.onchange = () => {
            f.target = selTgt.value;
            f.op    = (_PLE_OPS[f.target]     || [['equals']])[0][0];
            f.value = (_PLE_VAL1_OPTS[f.target] || [['']])[0][0];
            _pleRenderFilterTable(); // target change: op+val columns must change
        };
        tdTgt.appendChild(selTgt); tr.appendChild(tdTgt);

        // ── Op ──
        const tdOp = _mkTd();
        const ops = _PLE_OPS[f.target] || [['equals','等于']];
        const selOp = _mkSel(ops, f.op);
        if (!f.op) { f.op = ops[0][0]; selOp.value = f.op; }
        selOp.onchange = () => { f.op = selOp.value; };
        tdOp.appendChild(selOp); tr.appendChild(tdOp);

        // ── Value 1 ──
        const tdV1 = _mkTd();
        const vo = _PLE_VAL1_OPTS[f.target];
        if (vo) {
            const sel = _mkSel(vo, f.value);
            if (!f.value) { f.value = vo[0][0]; sel.value = f.value; }
            sel.onchange = () => { f.value = sel.value; };
            tdV1.appendChild(sel);
        } else if (f.target === 'position') {
            tdV1.innerHTML = '<span style="padding:4px 5px;color:#383838;font-size:10px">（自动）</span>';
        } else {
            const inp = _mkInp(f.target === 'length' ? 'number' : 'text', f.value,
                               f.target === 'color' ? 'Color 1' : f.target === 'length' ? '秒' : '');
            inp.oninput = () => { f.value = inp.value; };
            tdV1.appendChild(inp);
        }
        tr.appendChild(tdV1);

        // ── Value 2 (MIDI channel for outputName) ──
        const tdV2 = _mkTd();
        if (f.target === 'outputName') {
            const chOpts = [[-1,'任何'], ...Array.from({length:16},(_,i)=>[i,'Ch '+(i+1)])];
            const sel = _mkSel(chOpts, f.channel ?? -1);
            sel.onchange = () => { f.channel = parseInt(sel.value); };
            tdV2.appendChild(sel);
        }
        tr.appendChild(tdV2);

        // ── ) bracket ──
        const tdC = _mkTd();
        tdC.className = 'ple-brk-cell ' + (f.closeBracket ? 'ple-brk-on' : 'ple-brk-off');
        tdC.textContent = ')'; tdC.title = '点击切换闭括号';
        tdC.onclick = e => {
            e.stopPropagation();
            f.closeBracket = !f.closeBracket;
            tdC.className = 'ple-brk-cell ' + (f.closeBracket ? 'ple-brk-on' : 'ple-brk-off');
        };
        tr.appendChild(tdC);

        // ── Bool (AND/OR) ──
        const tdBool = _mkTd();
        if (idx < _pleFilters.length - 1) {
            const sel = _mkSel([['and','和'],['or','或']], f.logic);
            sel.className = 'ple-bool-sel';
            sel.onchange = () => { f.logic = sel.value; };
            tdBool.appendChild(sel);
        }
        tr.appendChild(tdBool);

        tbody.appendChild(tr);
    });
}

function pleAddFilter() {
    _pleFilters.push({
        openBracket: false,
        target: 'mediaType', op: 'equals', value: 'audio',
        channel: -1, closeBracket: false, logic: 'and',
    });
    _pleSelFilter = _pleFilters.length - 1;
    _pleRenderFilterTable();
}

function pleDeleteFilter() {
    if (_pleSelFilter < 0 || _pleSelFilter >= _pleFilters.length) return;
    _pleFilters.splice(_pleSelFilter, 1);
    _pleSelFilter = Math.min(_pleSelFilter, _pleFilters.length - 1);
    _pleRenderFilterTable();
}

// ── Action data ───────────────────────────────────────────────────────────────
const _PLE_ACT_TYPES = [
    ['trackOp','轨道操作'],['color','颜色'],['name','名称'],
    ['trim','音量修剪'],['start','起始位置'],['length','长度'],
];

const _PLE_ACT_FNS = {
    trackOp: [['mute','静音'],['solo','独奏'],['record','录音'],['monitor','监听'],
              ['automationRead','读'],['automationWrite','写'],
              ['eqBypass','EQ 旁通'],['insertsbypass','插入旁通'],['sendsbypass','发送旁通'],
              ['hideTrack','隐藏轨道'],['lanesActive','启用廊'],['folder','文件夹'],
              ['sendSlotByNum','通过编号启用发送槽位'],['insertSlotByNum','通过编号启用插入槽位'],
              ['connectOutput','连接输出'],['connectInput','连接输入']],
    color:   [['set','设为固定值'],['increment','递增'],['decrement','递减']],
    name:    [['prepend','预先'],['append','附加'],['replace','替换'],
              ['findReplace','替换搜索字符串'],['generate','生成名称'],
              ['eraseBefore','擦除前'],['eraseAfter','擦除后'],
              ['eraseStart','擦除前面字符'],['eraseEnd','擦除结束字符']],
    trim:    [['reduceDb','消减音量 dB'],['addDb','增加音量 dB'],['multiply','乘以'],['divide','除以']],
    start:   [['add','添加'],['subtract','减去'],['set','设置为固定值'],['moveToCursor','移到光标']],
    length:  [['add','添加'],['subtract','减去'],['set','设置为固定值']],
};

// ── Action table ──────────────────────────────────────────────────────────────
function _pleRenderActionTable() {
    const tbody = document.getElementById('ple-action-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (_pleActions.length === 0) {
        const tr = document.createElement('tr');
        tr.className = 'ple-empty-row';
        tr.innerHTML = '<td colspan="4">点击"插入"添加动作</td>';
        tbody.appendChild(tr);
        return;
    }

    _pleActions.forEach((a, idx) => {
        const tr = document.createElement('tr');
        if (idx === _pleSelAction) tr.classList.add('ple-sel');
        tr.onclick = e => {
            if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
            _pleUpdateActionSel(tbody, idx);
        };

        // ── Type ──
        const tdType = _mkTd();
        const selType = _mkSel(_PLE_ACT_TYPES, a.type);
        selType.onchange = () => {
            a.type = selType.value;
            const fns = _PLE_ACT_FNS[a.type];
            a.function = fns ? fns[0][0] : '';
            a.value = ''; a.value2 = '';
            _pleRenderActionTable(); // type change: function+value cells must change
        };
        tdType.appendChild(selType); tr.appendChild(tdType);

        // ── Function ──
        const tdFn = _mkTd();
        const fns = _PLE_ACT_FNS[a.type] || [];
        const selFn = _mkSel(fns, a.function);
        if (!a.function && fns.length) { a.function = fns[0][0]; selFn.value = a.function; }
        selFn.onchange = () => { a.function = selFn.value; };
        tdFn.appendChild(selFn); tr.appendChild(tdFn);

        // ── Value 1 ──
        const tdV1 = _mkTd();
        if (a.type === 'trackOp') {
            const sel = _mkSel([['toggle','切换'],['enable','启用'],['disable','禁用']], a.value || 'toggle');
            if (!a.value) { a.value = 'toggle'; sel.value = 'toggle'; }
            sel.onchange = () => { a.value = sel.value; };
            tdV1.appendChild(sel);
        } else {
            const isNum = a.type === 'trim' || a.type === 'start' || a.type === 'length';
            const inp = _mkInp(isNum ? 'number' : 'text', a.value,
                               a.type === 'color' ? 'Color 1' : isNum ? '数值' : '');
            inp.oninput = () => { a.value = inp.value; };
            tdV1.appendChild(inp);
        }
        tr.appendChild(tdV1);

        tr.appendChild(_mkTd()); // value2 reserved
        tbody.appendChild(tr);
    });
}

function pleAddAction() {
    _pleActions.push({ type: 'trackOp', function: 'mute', value: 'toggle', value2: '' });
    _pleSelAction = _pleActions.length - 1;
    _pleRenderActionTable();
}

function pleDeleteAction() {
    if (_pleSelAction < 0 || _pleSelAction >= _pleActions.length) return;
    _pleActions.splice(_pleSelAction, 1);
    _pleSelAction = Math.min(_pleSelAction, _pleActions.length - 1);
    _pleRenderActionTable();
}

function pleProcessChange() { }

// ── Pre/Post command slots ────────────────────────────────────────────────────
const _PLE_CMD_CATS = [
    '','Edit','Audio','MIDI','Transport',
    'Process Project Logical Editor',
    'Channel & Track Visibility','Zoom','Editors','ADM Editor','Note Expression',
];

function _pleRenderCmdSlots() {
    ['pre','post'].forEach(prefix => {
        const cont = document.getElementById(`ple-${prefix}-slots`);
        if (!cont || cont.children.length > 0) return;
        for (let i = 0; i < 4; i++) {
            const slot = document.createElement('div');
            slot.className = 'ple-cmd-slot';

            const catSel = document.createElement('select');
            catSel.id = `ple-${prefix}-cat-${i}`;
            _PLE_CMD_CATS.forEach(c => {
                const o = document.createElement('option');
                o.value = c; o.textContent = c || '-- 分类 --';
                catSel.appendChild(o);
            });

            const nameInp = document.createElement('input');
            nameInp.id = `ple-${prefix}-name-${i}`;
            nameInp.type = 'text'; nameInp.placeholder = '命令名称';

            const plus = document.createElement('span');
            plus.style.cssText = 'color:#2a2a2a;font-size:11px;flex-shrink:0';
            plus.textContent = '+';

            slot.appendChild(catSel); slot.appendChild(nameInp); slot.appendChild(plus);
            cont.appendChild(slot);
        }
    });
}

function pleCmdToggle() {
    _pleCmdOpen = !_pleCmdOpen;
    const body  = document.getElementById('ple-cmd-body');
    const arrow = document.getElementById('ple-cmd-arrow');
    if (body)  body.style.display = _pleCmdOpen ? '' : 'none';
    if (arrow) arrow.textContent  = _pleCmdOpen ? '▼' : '▶';
}

// ── DSL conversion: row model → token array for composePLE() ─────────────────
function _pleRowsToTokens(rows) {
    const tokens = [];
    rows.forEach((r, i) => {
        if (r.openBracket)  tokens.push({ logic: '(' });
        const f = { target: r.target, op: r.op, value: r.value };
        if (r.target === 'outputName') f.channel = r.channel ?? -1;
        tokens.push(f);
        if (r.closeBracket) tokens.push({ logic: ')' });
        if (i < rows.length - 1) tokens.push({ logic: r.logic === 'or' ? 'OR' : 'AND' });
    });
    return tokens;
}

function _pleBuildDsl() {
    const pt = document.getElementById('ple-process');
    return {
        processType:  pt ? pt.value : 'select',
        context:      'event',
        filters:      _pleRowsToTokens(_pleFilters),
        actions:      _pleActions.map(a => ({
            type:     a.type,
            function: a.function,
            value:    (a.type === 'trim' || a.type === 'start' || a.type === 'length')
                      ? parseFloat(a.value || '1') : a.value,
        })),
        preCommands:  _pleReadCmds('pre'),
        postCommands: _pleReadCmds('post'),
    };
}

function _pleReadCmds(prefix) {
    const cmds = [];
    for (let i = 0; i < 4; i++) {
        const cat  = document.getElementById(`ple-${prefix}-cat-${i}`);
        const name = document.getElementById(`ple-${prefix}-name-${i}`);
        if (cat && name && cat.value && name.value.trim())
            cmds.push({ category: cat.value, name: name.value.trim() });
    }
    return cmds;
}

// ── Run ───────────────────────────────────────────────────────────────────────
async function pleRun() {
    const resultEl = document.getElementById('ple-result');
    if (!resultEl) return;
    resultEl.style.display = ''; resultEl.className = 'ple-result'; resultEl.textContent = '执行中...';
    let dsl;
    try { dsl = _pleBuildDsl(); } catch (e) {
        resultEl.className = 'ple-result err';
        resultEl.textContent = '❌ XML 生成失败: ' + e.message; return;
    }
    const result = await pleExecuteTemp(dsl);
    resultEl.className  = result.success ? 'ple-result ok' : 'ple-result err';
    resultEl.textContent = result.success ? '✓ 执行成功' : '❌ ' + (result.error || JSON.stringify(result));
}

// ── Save ──────────────────────────────────────────────────────────────────────
async function pleSaveDialog() {
    const name = window.prompt('预设名称（保存到 Nuendo PLE 用户预设目录）:', '新预设');
    if (!name || !name.trim()) return;
    const resultEl = document.getElementById('ple-result');
    if (resultEl) { resultEl.style.display=''; resultEl.className='ple-result'; resultEl.textContent='保存中...'; }
    let dsl;
    try { dsl = _pleBuildDsl(); } catch(e) {
        if (resultEl) { resultEl.className='ple-result err'; resultEl.textContent='❌ '+e.message; } return;
    }
    const r = await pleSavePreset(name.trim(), dsl);
    if (resultEl) {
        resultEl.className  = r.success ? 'ple-result ok' : 'ple-result err';
        resultEl.textContent = r.success ? '✓ 预设已保存: ' + name.trim() : '❌ ' + (r.error||'');
    }
}

// ── Init ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    _pleRenderFilterTable();
    _pleRenderActionTable();
    _pleRenderCmdSlots();
});
