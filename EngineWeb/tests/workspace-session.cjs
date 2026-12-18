// Exercise window ownership and FIFO calls without starting a DAW, browser or Host.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const session = fs.readFileSync(path.join(__dirname, '../../VenusSKI/Source/panel/js/browser-workspace.js'), 'utf8');
const view = fs.readFileSync(path.join(__dirname, '../features/engine_console/web/app.js'), 'utf8');

test('a tool can use the current lease before mounting and after unloading the settings view', async () => {
  const sockets = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    reply(state, fields = {}) { this.onmessage({data:JSON.stringify({state, ...fields})}); }
    close() { this.readyState = 3; this.onclose({code:1000}); }
  }
  function createWindow(parent) {
    const window = new EventTarget();
    window.parent = parent || window;
    const elements = new Map();
    const document = new EventTarget();
    document.getElementById = id => {
      if (id === 'tool-stage') return null;
      if (!elements.has(id)) elements.set(id, {classList:{toggle() {}}});
      return elements.get(id);
    };
    const ctx = {window, document, WebSocket:Socket, console, location:{protocol:'http:', hash:'', host:'localhost'},
      localStorage:{getItem:() => 'test-session'}, setInterval:() => 1, clearInterval() {}};
    vm.runInNewContext(session, ctx);
    if (parent) vm.runInNewContext(view, ctx);
    return {window, elements};
  }
  const {window} = createWindow();
  const api = window.VenusHarken;
  const [socket] = sockets;
  const idle = {active:null, selected:{build:'test'}, mine:false, users:0};
  const live = {active:{pid:123, rate:48000}, selected:idle.selected, mine:true, users:1};
  const acquire = api.acquire(); // A tool can call before the welcome snapshot.
  socket.onopen();
  socket.reply(idle);
  await new Promise(setImmediate);
  assert.equal(socket.sent[1].action, 'acquire');
  socket.reply(live);
  assert.equal((await acquire).users, 1);

  const settings = createWindow(window);
  assert.equal(settings.window.VenusHarken, api);
  assert.equal(settings.elements.get('badge').textContent, '本窗口已接入');
  settings.window.dispatchEvent(new Event('pagehide'));
  assert.equal(socket.readyState, Socket.OPEN);
  const status = api.status();
  const audition = api.audition();
  await new Promise(setImmediate);
  assert.deepEqual(socket.sent.slice(2).map(m => m.action), ['status', 'audition']);
  socket.reply(live);
  socket.reply(live, {audition:{voice:'7', firing:'8'}});
  assert.equal((await status).active.pid, 123);
  assert.equal((await audition).voice, '7');
  assert.equal(createWindow(window).elements.get('badge').textContent, '本窗口已接入');
  assert.equal(sockets.length, 1);

  const outstanding = api.status();
  await new Promise(setImmediate);
  window.dispatchEvent(new Event('pagehide'));
  await assert.rejects(outstanding, /窗口已关闭/);
  assert.equal(socket.readyState, 3);
});
