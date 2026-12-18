// ── Tool schema helpers ───────────────────────────────────────────────────────
function _toolSafeName(name) { return name.replace(/[^a-zA-Z0-9_-]/g, '_'); }

function buildToolSchemas(provType) {
  function paramsToSchema(params) {
    if (!params || params.length === 0) return { type: 'object', properties: {} };
    const props = {}, req = [];
    for (const p of params) {
      const prop = { type: p.t === 'number' ? 'number' : 'string', description: p.l };
      if (p.t === 'select' && p.opts) prop.enum = p.opts;
      props[p.k] = prop;
      req.push(p.k);
    }
    return { type: 'object', properties: props, required: req };
  }

  const defs = CAPS.map(cap => ({
    safeName: _toolSafeName(cap.name),
    origName: cap.name,
    desc: cap.sub,
    schema: paramsToSchema(cap.params),
  }));
  defs.push({
    safeName: 'Execute_Nuendo_Command',
    origName: 'Execute Command',
    desc: '触发 Nuendo 内置指令（2000+ 可用），category 如 Transport/Edit/File，command 如 Start/Undo/Save',
    schema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '指令分类，如 Transport' },
        command:  { type: 'string', description: '指令名称，如 Start' },
      },
      required: ['category', 'command'],
    },
  });

  if (provType === 'anthropic') {
    return defs.map(d => ({ name: d.safeName, description: d.desc, input_schema: d.schema }));
  }
  return defs.map(d => ({ type: 'function', function: { name: d.safeName, description: d.desc, parameters: d.schema } }));
}

function resolveToolName(safeName) {
  if (safeName === 'Execute_Nuendo_Command') return 'Execute Command';
  const cap = CAPS.find(c => _toolSafeName(c.name) === safeName);
  return cap ? cap.name : safeName;
}

// Convert chatHistory (stored in Anthropic format) → OpenAI message array
const signedAssistantReplies = new WeakMap();
function toOpenAIMessages(history, endpoint) {
  const out = [];
  for (const msg of history) {
    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        out.push({ role: 'user', content: msg.content });
      } else if (Array.isArray(msg.content)) {
        for (const blk of msg.content) {
          if (blk.type === 'tool_result')
            out.push({ role: 'tool', tool_call_id: blk.tool_use_id, content: blk.content });
        }
      }
    } else if (msg.role === 'assistant') {
      const signed = signedAssistantReplies.get(msg);
      if (signed && signed.endpoint === endpoint) {
        out.push(signed.reply);
        continue;
      }
      if (typeof msg.content === 'string') {
        out.push({ role: 'assistant', content: msg.content });
      } else if (Array.isArray(msg.content)) {
        const texts = msg.content.filter(b => b.type === 'text');
        const tools = msg.content.filter(b => b.type === 'tool_use');
        const am = { role: 'assistant', content: texts.map(b => b.text).join('') || null };
        if (tools.length > 0)
          am.tool_calls = tools.map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } }));
        out.push(am);
      }
    }
  }
  return out;
}

// ── Multi-provider Agent ──────────────────────────────────────────────────────
function anthropicHeaders(key) {
  return {'content-type':'application/json', 'x-api-key':key, 'anthropic-version':'2023-06-01',
          'anthropic-dangerous-direct-browser-access':'true'};
}

async function callAnthropic(endpoint, key, model, sys, msgs, maxTokens, tools) {
  const body = { model, max_tokens: maxTokens, system: sys, messages: msgs };
  if (tools && tools.length > 0) body.tools = tools;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: anthropicHeaders(key),
    body: JSON.stringify(body)
  });
  return await resp.json();
}

// Streaming variant — calls onDelta(text) for each text chunk, returns {content:[...]} same as callAnthropic
async function callAnthropicStream(endpoint, key, model, sys, msgs, maxTokens, tools, onDelta, signal) {
  const body = { model, max_tokens: maxTokens, stream: true, messages: msgs };
  if (sys) body.system = sys;
  if (tools && tools.length > 0) body.tools = tools;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: anthropicHeaders(key),
    body: JSON.stringify(body), signal
  });
  if (!resp.ok) {
    let err; try { err = await resp.json(); } catch { err = { error: { message: 'HTTP ' + resp.status } }; }
    return err;
  }
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '', blocks = {}, inputAcc = {};
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n'); buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const s = line.slice(6).trim();
      if (s === '[DONE]') continue;
      let d; try { d = JSON.parse(s); } catch { continue; }
      const ev = d.type;
      if (ev === 'content_block_start') {
        const b = d.content_block, i = d.index;
        blocks[i] = { type: b.type };
        if (b.type === 'text') blocks[i].text = b.text || '';
        else if (b.type === 'tool_use') { blocks[i].id = b.id; blocks[i].name = b.name; inputAcc[i] = ''; }
      } else if (ev === 'content_block_delta') {
        const dl = d.delta, i = d.index;
        if (!blocks[i]) continue;
        if (dl.type === 'text_delta') { blocks[i].text += dl.text; onDelta && onDelta(dl.text); }
        else if (dl.type === 'input_json_delta') { inputAcc[i] = (inputAcc[i] || '') + dl.partial_json; }
      } else if (ev === 'content_block_stop') {
        const i = d.index;
        if (blocks[i] && blocks[i].type === 'tool_use') {
          try { blocks[i].input = JSON.parse(inputAcc[i] || '{}'); } catch { blocks[i].input = {}; }
        }
      } else if (ev === 'error') {
        return { error: d.error || { message: 'stream error' } };
      }
    }
  }
  const content = Object.keys(blocks).sort((a, b) => +a - +b).map(i => blocks[i]);
  return { content };
}

async function callOpenAICompat(endpoint, key, model, sys, msgs, maxTokens, tools) {
  if (!endpoint) return { error: { message: '请在设置中配置 API 端点 URL。' } };
  const allMsgs = sys ? [{ role: 'system', content: sys }, ...msgs] : msgs;
  const body = { model, max_tokens: maxTokens, messages: allMsgs };
  if (tools && tools.length > 0) body.tools = tools;
  const headers = { 'content-type': 'application/json' };
  if (key) headers['Authorization'] = 'Bearer ' + key;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  return await resp.json();
}

// Streaming variant for OpenAI-compat providers (Gemini, etc.)
// Returns {choices:[{message:{content, tool_calls}}]} — same shape as non-streaming
async function callOpenAICompatStream(endpoint, key, model, sys, msgs, maxTokens, tools, onDelta, signal) {
  if (!endpoint) return { error: { message: '请在设置中配置 API 端点 URL。' } };
  const allMsgs = sys ? [{ role: 'system', content: sys }, ...msgs] : msgs;
  const body = { model, max_tokens: maxTokens, messages: allMsgs, stream: true };
  if (tools && tools.length > 0) body.tools = tools;
  const headers = { 'content-type': 'application/json' };
  if (key) headers['Authorization'] = 'Bearer ' + key;
  const resp = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!resp.ok) {
    let err; try { err = await resp.json(); } catch { err = { error: { message: 'HTTP ' + resp.status } }; }
    return err;
  }
  // Fallback: if server returned JSON instead of SSE (endpoint doesn't support streaming)
  const ct = resp.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return await resp.json();
  }
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '', textContent = '', messageExtra;
  const calls = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n'); buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const s = line.slice(6).trim();
      if (s === '[DONE]') continue;
      let d; try { d = JSON.parse(s); } catch { continue; }
      if (d.error) return { error: d.error };
      const delta = d.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.extra_content?.google?.thought_signature) messageExtra = delta.extra_content;
      if (delta.content) { textContent += delta.content; onDelta && onDelta(delta.content); }
      if (delta.tool_calls) {
        for (const [position, tc] of delta.tool_calls.entries()) {
          let index = tc.index;
          if (index == null && tc.id) {
            index = calls.findIndex(call => call?.id === tc.id);
            if (index < 0) index = calls.length;
          }
          index ??= position;
          const call = calls[index] ||= { id:'', type:'function', function:{ name:'', arguments:'' } };
          if (tc.id) call.id = tc.id;
          if (tc.function?.name) call.function.name = tc.function.name;
          if (tc.function?.arguments) call.function.arguments += tc.function.arguments;
          if (tc.extra_content?.google?.thought_signature) call.extra_content = tc.extra_content;
        }
      }
    }
  }
  const message = { content: textContent || null };
  if (calls.length > 0) message.tool_calls = calls.filter(Boolean);
  if (messageExtra) message.extra_content = messageExtra;
  return { choices: [{ message }] };
}

// ── Chat helpers ──────────────────────────────────────────────────────────────
function addChat(role, text, cls = '', id = '') {
  const chat = document.getElementById('chat');
  const msg = document.createElement('div');
  msg.className = 'msg ' + role;
  const b = document.createElement('div');
  b.className = 'bubble' + (cls ? ' ' + cls : '');
  if (id) b.id = id;
  b.textContent = text;
  const t = document.createElement('div');
  t.className = 'msg-t';
  t.textContent = now();
  msg.appendChild(b);
  msg.appendChild(t);
  chat.appendChild(msg);
  chat.scrollTop = chat.scrollHeight;
}

// ── Settings ──────────────────────────────────────────────────────────────────
// Only the current workspace window owns this map. Never serialize it to the V bridge.
const keyOwner = document.body.dataset.workspacePage === 'agent' && parent !== window &&
  parent.location.origin === location.origin ? parent : window;
const windowKeys = keyOwner.venusSessionKeys ??= new Map();
function keySlot(id) {
  return id === 'custom' ? id + ':' + (panelSettings.getItem('venus_endpoint_custom') || '') : id;
}
function agentKey(id) { return windowKeys.get(keySlot(id)) || ''; }
function setAgentKey(id, value) {
  if (value) windowKeys.set(keySlot(id), value);
  else windowKeys.delete(keySlot(id));
  keyOwner.dispatchEvent(new Event('venus-session-key'));
}

function spProviderChange() {
  const sel = document.getElementById('sp-provider');
  const provId = sel ? sel.value : 'anthropic';
  const prov = PROVIDERS.find(p => p.id === provId) || PROVIDERS[0];
  // Update key field
  const keyEl = document.getElementById('sp-apikey');
  if (keyEl) keyEl.value = agentKey(provId) || '';
  // Update key hint
  const hint = document.getElementById('sp-keyhint');
  if (hint) hint.textContent = '(' + (prov.keyHint || '') + ')';
  // Show/hide endpoint field
  const epField = document.getElementById('sp-endpoint-field');
  if (epField) epField.style.display = provId === 'custom' ? 'block' : 'none';
  const epEl = document.getElementById('sp-endpoint');
  if (epEl) {
    epEl.value = panelSettings.getItem('venus_endpoint_custom') || '';
    epEl.oninput = () => {
      if (keyEl && provId === 'custom') keyEl.value = windowKeys.get('custom:' + epEl.value.trim()) || '';
    };
  }
  // Rebuild model dropdown
  const modelSel = document.getElementById('sp-model');
  if (modelSel) {
    if (prov.models.length > 0) {
      const saved = getPresetModel(prov);
      modelSel.innerHTML = prov.models.map(m =>
        `<option value="${m}"${m===saved?' selected':''}>${m}</option>`
      ).join('');
      modelSel.style.display = '';
    } else {
      modelSel.innerHTML = '<option value="">（无预设）</option>';
    }
  }
  const cust = document.getElementById('sp-model-custom');
  if (cust) cust.value = panelSettings.getItem('venus_model_custom_' + provId) || '';
}

function openSettingsPanel() {
  const prov = getCurrentProvider();
  const spProv = document.getElementById('sp-provider');
  if (spProv) spProv.value = prov.id;
  spProviderChange();
  const tok = document.getElementById('sp-tokens');
  if (tok) tok.value = panelSettings.getItem('venus_max_tokens') || '4096';
  const sys = document.getElementById('sp-sysprompt');
  if (sys) sys.value = panelSettings.getItem('venus_sysprompt') || sys.value;
  const xp = document.getElementById('sp-xmlpath');
  if (xp) xp.value = panelSettings.getItem('venus_xmlpath') || '';
}
function openSettings() { switchTab('settings'); }
function closeSettings() { switchTab('agent'); }
function spTab(el, id) {
  document.querySelectorAll('.sp-tab').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  ['api','sys'].forEach(t => {
    const e = document.getElementById('tab-'+t);
    if (e) e.style.display = t === id ? 'block' : 'none';
  });
}
function saveSysSettings() {
  const xp = document.getElementById('sp-xmlpath');
  if (xp) panelSettings.setItem('venus_xmlpath', xp.value.trim());
  switchTab('agent');
}
function reloadNuendoCmds() {
  nuendoCmds = null;
  nuendoCmdsLoading = false;
  closeSettings();
  setMode('nuendo');
}
function saveSettings() {
  const spProv = document.getElementById('sp-provider');
  const provId = spProv ? spProv.value : 'anthropic';
  panelSettings.setItem('venus_provider', provId);
  // Sync api-provider dropdown in bar
  const barSel = document.getElementById('api-provider');
  if (barSel) barSel.value = provId;
  const epEl = document.getElementById('sp-endpoint');
  if (epEl && provId === 'custom') panelSettings.setItem('venus_endpoint_custom', epEl.value.trim());
  // Save key
  const keyEl = document.getElementById('sp-apikey');
  if (keyEl) {
    setAgentKey(provId, keyEl.value);
    // Sync bar key field if same provider
    if (provId === (panelSettings.getItem('venus_provider') || 'anthropic')) {
      const barKey = document.getElementById('api-key');
      if (barKey) barKey.value = keyEl.value;
    }
  }
  // Save model
  const modelSel = document.getElementById('sp-model');
  const custMod = document.getElementById('sp-model-custom');
  if (modelSel) panelSettings.setItem('venus_model_' + provId, modelSel.value);
  if (custMod) panelSettings.setItem('venus_model_custom_' + provId, custMod.value.trim());
  // Save tokens + system prompt
  const tok = document.getElementById('sp-tokens');
  if (tok) panelSettings.setItem('venus_max_tokens', tok.value);
  const sys = document.getElementById('sp-sysprompt');
  if (sys) panelSettings.setItem('venus_sysprompt', sys.value);
  // Save xml path
  const xp = document.getElementById('sp-xmlpath');
  if (xp) panelSettings.setItem('venus_xmlpath', xp.value.trim());
  updateApiStatus();
  switchTab('agent');
}
function testConn() {
  callIPC('Transport Info', {}).then(r => {
    const ok = r && (r.success !== false);
    alert(ok ? 'IPC 连接正常\nVenusSKI 已加载' : 'IPC 连接异常: ' + JSON.stringify(r));
  }).catch(e => alert('连接失败: ' + e));
}
function clearKey() {
  const prov = getCurrentProvider();
  const id = document.getElementById('sp-provider')?.value || prov.id;
  setAgentKey(id, '');
  const barKey = document.getElementById('api-key');
  if (barKey && id === prov.id) barKey.value = '';
  const spKey = document.getElementById('sp-apikey');
  if (spKey) spKey.value = '';
  updateApiStatus();
}

// ── Provider switching (API bar) ──────────────────────────────────────────────
function onProviderChange() {
  const sel = document.getElementById('api-provider');
  const provId = sel ? sel.value : 'anthropic';
  panelSettings.setItem('venus_provider', provId);
  const prov = PROVIDERS.find(p => p.id === provId) || PROVIDERS[0];
  const keyEl = document.getElementById('api-key');
  if (keyEl) {
    keyEl.value = agentKey(provId) || '';
    keyEl.placeholder = prov.keyHint || 'API Key...';
  }
  updateApiStatus();
  updateAgentDisclosure();
}

function onKeyInput() {
  const prov = getCurrentProvider();
  const v = document.getElementById('api-key').value;
  setAgentKey(prov.id, v);
  updateApiStatus();
}

// ── API status ────────────────────────────────────────────────────────────────
function updateApiStatus() {
  const prov = getCurrentProvider();
  const v = agentKey(prov.id) || document.getElementById('api-key')?.value || '';
  const tag = document.getElementById('api-tag');
  if (!tag) return;
  if (prov.id === 'custom') {
    const ep = panelSettings.getItem('venus_endpoint_custom') || '';
    if (ep) { tag.textContent = '自定义'; tag.className = 'api-tag'; }
    else { tag.textContent = '需配置端点'; tag.className = 'api-tag off'; }
  } else if (v.length > 4) {
    tag.textContent = '已配置'; tag.className = 'api-tag';
  } else {
    tag.textContent = '未配置'; tag.className = 'api-tag off';
  }
}

