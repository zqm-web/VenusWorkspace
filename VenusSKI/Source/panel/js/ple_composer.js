// ple_composer.js — DSL JSON -> PLE XML composer
// Depends on: ple_schema.js (must be loaded first)
//
// DSL format (all fields optional except filters):
// {
//   name:        string   (preset name, used for Execute Command; default "_venus_tmp")
//   processType: string   ("select"|"transform"|"delete"|"deselect", default "select")
//   context:     string   ("event"|"track"|"both", default "event")
//   filters:     Array    (see filter objects below)
//   actions:     Array    (see action objects below; only for transform)
//   preCommands: Array    [{category, name}] up to 4
//   postCommands:Array    [{category, name}] up to 4
// }
//
// Filter object (inside filters[]):
//   Logic token:  {logic: "("|")"|"AND"|"OR"}
//   Target:       {target: "mediaType"|"containerType"|"flags"|"name"|"color"|
//                           "outputName"|"length"|"position",
//                  op: "equals"|"notEquals"|"contains"|"notContains"|
//                      "propertyIsSet"|"propertyNotSet"|
//                      "insideCycle"|"beforeCursor"|"afterCursor"|...
//                  value: string|number|boolean  (depends on target)
//
// Action object (inside actions[]):
//   {type: "color"|"name"|"trackOp"|"trim", function: string, value: string|number}
//
// Returns: XML string (UTF-8, ready to write to .xml file)
// Throws:  Error if required fields are missing or unknown

let _ple_id = 1000;
function _nextId() { return _ple_id++; }

// ── XML helpers ────────────────────────────────────────────────────────────────
function _attr(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function _uintVal(min, max, value) {
    return `<obj class="LeUIntValue" name="Value2" ID="${_nextId()}">` +
           `<int name="Min" value="${min}"/><int name="Max" value="${max}"/>` +
           `<int name="Value" value="${value}"/></obj>`;
}

// ── Filter builders ────────────────────────────────────────────────────────────
function _buildToken(logic) {
    const digitMap = { '(': 101, ')': 102, 'AND': 103, 'OR': 104 };
    const d = digitMap[logic];
    if (d === undefined) throw new Error('Unknown logic token: ' + logic);
    return `<obj class="leToken" ID="${_nextId()}"><int name="Digit" value="${d}"/></obj>`;
}

function _resolveOp(opName) {
    const t = PLE_TYPE[opName];
    if (t === undefined) throw new Error('Unknown op: ' + opName);
    return t;
}

function _buildMediaTypeFilter(f) {
    const op  = _resolveOp(f.op || 'equals');
    const val = (typeof f.value === 'number') ? f.value : (PLE_MEDIA_TYPE[f.value] ?? 0);
    return `<obj class="leMediaTypeTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="LeMediaTypeValue" name="Value1" ID="${_nextId()}"><int name="Val" value="${val}"/></obj>` +
           _uintVal(0, 255, 0) +
           `</obj>`;
}

function _buildContainerTypeFilter(f) {
    const op  = _resolveOp(f.op || 'equals');
    const val = (typeof f.value === 'number') ? f.value : (PLE_CONTAINER_TYPE[f.value] ?? 3);
    return `<obj class="leContainerTypeTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="LeContainerTypeValue" name="Value1" ID="${_nextId()}"><int name="Val" value="${val}"/></obj>` +
           _uintVal(0, 255, 0) +
           `</obj>`;
}

function _buildFlagsFilter(f) {
    const opMap = { propertyIsSet: 211, propertyNotSet: 212, notSet: 224 };
    let op = opMap[f.op];
    if (op === undefined) op = 211;
    const val = (typeof f.value === 'number') ? f.value : (PLE_FLAG[f.value] ?? 0);
    return `<obj class="leFlagsTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="LeFlagsValue" name="Value1" ID="${_nextId()}">` +
           `<int name="Min" value="0"/><int name="Max" value="9"/><int name="Value" value="${val}"/></obj>` +
           _uintVal(0, 127, 0) +
           `</obj>`;
}

function _buildNameFilter(f) {
    const op  = _resolveOp(f.op || 'contains');
    const val = _attr(String(f.value ?? ''));
    return `<obj class="leNameTypeTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="UStringValue" name="Value1" ID="${_nextId()}">` +
           `<string name="String" value="${val}" wide="true"/></obj>` +
           _uintVal(0, 1, 0) +
           `</obj>`;
}

function _buildColorFilter(f) {
    const op  = _resolveOp(f.op || 'equals');
    const val = _attr(String(f.value ?? 'Color 1'));
    return `<obj class="leColorTypeTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="UStringValue" name="Value1" ID="${_nextId()}">` +
           `<string name="String" value="${val}" wide="true"/></obj>` +
           _uintVal(0, 1, 0) +
           `</obj>`;
}

function _buildOutputNameFilter(f) {
    const op  = _resolveOp(f.op || 'contains');
    const val = _attr(String(f.value ?? ''));
    const ch  = (typeof f.channel === 'number') ? f.channel : -1;
    return `<obj class="leOutputNameTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="UStringValue" name="Value1" ID="${_nextId()}">` +
           `<string name="String" value="${val}" wide="true"/></obj>` +
           `<obj class="PMidiChannelValue" name="Value2" ID="${_nextId()}">` +
           `<int name="Value" value="${ch}"/></obj>` +
           `</obj>`;
}

function _buildLengthFilter(f) {
    const op   = _resolveOp(f.op || 'lessThan');
    const secs = parseFloat(f.value ?? 2.0);
    return `<obj class="leLengthTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="LeTTimeValue" name="Value1" ID="${_nextId()}">` +
           `<member name="Time"><float name="Time" value="${secs}"/>` +
           `<member name="Domain"><int name="Type" value="0"/><float name="Period" value="1"/></member></member>` +
           `</obj>` +
           `<obj class="LeDomainTypeValue" name="Value2" ID="${_nextId()}"><int name="Val" value="0"/></obj>` +
           `</obj>`;
}

// position filter — only simple relative-cursor and cycle variants supported in v1
// value ignored for cursor/cycle ops; required for absolute position ops
function _buildPositionFilter(f) {
    const op = _resolveOp(f.op || 'insideCycle');
    return `<obj class="lePositionTarget" ID="${_nextId()}">` +
           `<int name="Digit" value="100"/><int name="Type" value="${op}"/><int name="DomainType" value="0"/>` +
           `<obj class="LeTTimeValue" name="Value1" ID="${_nextId()}">` +
           `<member name="MinTime"><float name="Time" value="0"/>` +
           `<member name="Domain"><int name="Type" value="1"/><float name="Period" value="1"/></member></member>` +
           `<member name="MaxTime"><float name="Time" value="31536000"/>` +
           `<member name="Domain"><int name="Type" value="1"/><float name="Period" value="1"/></member></member>` +
           `<float name="Time" value="0"/>` +
           `<member name="Domain"><int name="Type" value="0"/></member>` +
           `</obj>` +
           `<obj class="LeDomainTypeValue" name="Value2" ID="${_nextId()}"><int name="Val" value="1"/></obj>` +
           `</obj>`;
}

function _buildFilter(f) {
    if (f.logic !== undefined) return _buildToken(f.logic);
    const builders = {
        mediaType:     _buildMediaTypeFilter,
        containerType: _buildContainerTypeFilter,
        flags:         _buildFlagsFilter,
        name:          _buildNameFilter,
        color:         _buildColorFilter,
        outputName:    _buildOutputNameFilter,
        length:        _buildLengthFilter,
        position:      _buildPositionFilter,
    };
    const fn = builders[f.target];
    if (!fn) throw new Error('Unknown filter target: ' + f.target);
    return fn(f);
}

// ── Action builders ────────────────────────────────────────────────────────────
function _buildColorAction(a) {
    const fn  = (typeof a.function === 'number') ? a.function
              : (PLE_COLOR_FN[a.function] ?? PLE_COLOR_FN.set);
    const val = _attr(String(a.value ?? 'Color 1'));
    return `<obj class="leActionTargetColor" ID="${_nextId()}">` +
           `<int name="Function" value="${fn}"/><int name="Type" value="${PLE_ACTION_TYPE.color}"/>` +
           `<obj class="UStringValue" name="Value1" ID="${_nextId()}">` +
           `<string name="String" value="${val}" wide="true"/></obj>` +
           `<obj class="UFloatValue" name="Value2" ID="${_nextId()}"><float name="Value" value="0"/></obj>` +
           `</obj>`;
}

function _buildNameAction(a) {
    const fn  = (typeof a.function === 'number') ? a.function
              : (PLE_NAME_FN[a.function] ?? PLE_NAME_FN.prepend);
    const val = _attr(String(a.value ?? ''));
    return `<obj class="leActionTargetName" ID="${_nextId()}">` +
           `<int name="Function" value="${fn}"/><int name="Type" value="${PLE_ACTION_TYPE.name}"/>` +
           `<obj class="UStringValue" name="Value1" ID="${_nextId()}">` +
           `<string name="String" value="${val}" wide="true"/></obj>` +
           `<obj class="LeMagicNamesValue" name="Value2" ID="${_nextId()}"><int name="Value" value="3"/></obj>` +
           `</obj>`;
}

function _buildTrackOpAction(a) {
    const fn  = (typeof a.function === 'number') ? a.function
              : (PLE_TRACK_OP_FN[a.function] ?? PLE_TRACK_OP_FN.mute);
    const opv = (typeof a.value === 'number') ? a.value
              : (PLE_OP_VAL[a.value] ?? PLE_OP_VAL.toggle);
    return `<obj class="leActionTargetTrackOp" ID="${_nextId()}">` +
           `<int name="Function" value="${fn}"/><int name="Type" value="${PLE_ACTION_TYPE.trackOp}"/>` +
           `<obj class="LeGenericOpValue" name="Value1" ID="${_nextId()}"><int name="Val" value="${opv}"/></obj>` +
           _uintVal(0, 1, 0) +
           `</obj>`;
}

function _buildTrimAction(a) {
    const fn  = (typeof a.function === 'number') ? a.function
              : (PLE_TRIM_FN[a.function] ?? PLE_TRIM_FN.reduceDb);
    const val = parseFloat(a.value ?? 1.0);
    return `<obj class="leActionTargetTrim" ID="${_nextId()}">` +
           `<int name="Function" value="${fn}"/><int name="Type" value="${PLE_ACTION_TYPE.trim}"/>` +
           `<obj class="LeUFloatValue" name="Value1" ID="${_nextId()}">` +
           `<int name="Min" value="-100"/><int name="Max" value="100"/><float name="Value" value="${val}"/></obj>` +
           _uintVal(0, 127, 0) +
           `</obj>`;
}

function _buildAction(a) {
    const builders = {
        color:   _buildColorAction,
        name:    _buildNameAction,
        trackOp: _buildTrackOpAction,
        trim:    _buildTrimAction,
    };
    const fn = builders[a.type];
    if (!fn) throw new Error('Unknown action type: ' + a.type);
    return fn(a);
}

// ── Pre/Post command lists ─────────────────────────────────────────────────────
function _buildCommandLists(prefix, cmds) {
    const slots = 4;
    const cats  = Array(slots).fill('');
    const names = Array(slots).fill('');
    const states= Array(slots).fill(0);
    const list  = (cmds || []).slice(0, slots);
    list.forEach((c, i) => {
        if (c && c.category && c.name) {
            cats[i]   = _attr(c.category);
            names[i]  = _attr(c.name);
            states[i] = 1;
        }
    });
    const catItems   = cats.map(v => `<item value="${v}"/>`).join('');
    const nameItems  = names.map(v => `<item value="${v}"/>`).join('');
    const stateItems = states.map(v => `<item value="${v}"/>`).join('');
    return `<list name="${prefix}Category" type="string">${catItems}</list>` +
           `<list name="${prefix}Name" type="string">${nameItems}</list>` +
           `<list name="${prefix}State" type="int">${stateItems}</list>`;
}

// ── Main compose function ──────────────────────────────────────────────────────
function composePLE(dsl) {
    _ple_id = 1000;  // reset ID counter for reproducible output

    const pt  = PLE_PROCESS_TYPE[dsl.processType] ?? PLE_PROCESS_TYPE.select;
    const ctx = PLE_CONTEXT[dsl.context] ?? PLE_CONTEXT.event;

    const filterXml  = (dsl.filters  || []).map(_buildFilter).join('');
    const actionXml  = (dsl.actions  || []).map(_buildAction).join('');
    const preLists   = _buildCommandLists('pre',  dsl.preCommands);
    const postLists  = _buildCommandLists('post', dsl.postCommands);

    return `<?xml version="1.0" encoding="utf-8"?>\n` +
`<Project_Logical_EditorPreset>\n` +
`   <list name="Version" type="list">\n` +
`      <item>\n` +
`         <string name="AppName" value="Nuendo"/>\n` +
`         <int name="AppVersion" value="14"/>\n` +
`      </item>\n` +
`   </list>\n` +
`   <member name="Attributes">\n` +
`      <int name="VersionMagic" value="16384"/>\n` +
`      <member name="ExpertSetting"><int name="Value" value="1"/><int name="Min" value="0"/><int name="Max" value="1"/></member>\n` +
`      <member name="Info"><string name="s" value="" wide="true"/></member>\n` +
`      <list name="Actions" type="obj">${actionXml}</list>\n` +
`      <list name="Filter" type="obj">${filterXml}</list>\n` +
`      <member name="PostName"><string name="s" value="" wide="true"/></member>\n` +
`      <member name="processType"><int name="Value" value="${pt}"/><int name="Min" value="0"/><int name="Max" value="8"/></member>\n` +
`      <member name="Context"><int name="Value" value="${ctx}"/><int name="Min" value="0"/><int name="Max" value="2"/></member>\n` +
`      <int name="VersionMagic12" value="4608"/>\n` +
`      <int name="nPreProcessors" value="4"/>\n` +
`      <int name="nPostProcessors" value="4"/>\n` +
`      ${preLists}\n` +
`      ${postLists}\n` +
`   </member>\n` +
`</Project_Logical_EditorPreset>`;
}

// ── High-level helpers used by ple.js ─────────────────────────────────────────

// Execute a PLE DSL: write temp file -> Execute Command -> delete file
async function pleExecuteTemp(dsl) {
    const uid  = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const name = '_venus_tmp_' + uid;
    if (!PLE_PRESET_DIR) return {success:false, error:'无法确定当前用户的 Nuendo 预设目录。'};
    const path = PLE_PRESET_DIR + name + '.xml';
    const xml  = composePLE({ ...dsl, name });

    const wr = await callIPC('Write File', { path, content: xml });
    if (!wr.success) return { success: false, error: 'write_failed: ' + (wr.error || ''), path };

    const ex = await callIPC('Execute Command', {
        category: 'Process Project Logical Editor',
        command:  name,
    });

    await callIPC('Delete File', { path });
    return ex;
}

// Save a named PLE preset to Venus\ directory
async function pleSavePreset(name, dsl) {
    if (!PLE_PRESET_DIR) return {success:false, error:'无法确定当前用户的 Nuendo 预设目录。'};
    const path = PLE_PRESET_DIR + name + '.xml';
    const xml  = composePLE({ ...dsl, name });
    return callIPC('Write File', { path, content: xml });
}
