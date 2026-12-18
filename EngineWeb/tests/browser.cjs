// Windows acceptance test. Uses a disposable configuration and a real Host.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const root = path.join(__dirname, "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "harken-web-test-"));
const stateDir = path.join(scratch, "VenusSound", "EngineWeb");
const base = "http://127.0.0.1:48765";
let bridge, browser;
const children = [];
function child(script, args = [], env = process.env) {
  const p = cp.spawn("python", ["-u", path.join(root, script), ...args], {env, windowsHide:true});
  children.push(p);
  p.stderr.on("data", b => process.stderr.write(b));
  return p;
}
function alive(pid) {
  try { process.kill(Number(pid), 0); return true; } catch (e) { if (e.code === "ESRCH") return false; throw e; }
}
async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await sleep(80);
  }
  throw Error(message);
}
async function startBridge() {
  bridge = child("bridge.py", [], {...process.env, LOCALAPPDATA:scratch});
  await until(async () => {
    if (bridge.exitCode !== null) throw Error("Test bridge could not claim the port");
    try {
      const {token} = JSON.parse(fs.readFileSync(path.join(stateDir, "session.json")));
      const expected = require("node:crypto").createHash("sha256").update(token).digest("hex");
      return (await (await fetch(base + "/identity")).text()) === expected;
    } catch { return false; }
  }, "Bridge startup timed out");
  return JSON.parse(fs.readFileSync(path.join(stateDir, "session.json"))).token;
}
const val = (page, id) => page.locator("#" + id).innerText();
async function waitText(page, id, value) {
  await page.waitForFunction(([id, value]) => document.getElementById(id).textContent === value, [id, value]);
}
async function listen(page) {
  let probe, recording;
  if (process.env.WASAPI_PROBE === "1") {
    probe = child("tests/output_probe.py");
    let out = "";
    probe.stdout.on("data", b => { out += b; });
    recording = new Promise(resolve => probe.on("exit", code => resolve({code, output:out})));
    await until(() => out.includes("READY"), "Loopback failed to start");
  }
  await page.click("#audition");
  await waitText(page, "feedback", "测试音播放完毕。");
  if (recording) {
    const r = await recording;
    console.log(r.output.trim());
    assert.equal(r.code, 0, "No confirmed 440 Hz in default device loopback");
  }
}
async function run() {
  const token = await startBridge();
  browser = await chromium.launch(process.env.EDGE_EXE ? {executablePath:process.env.EDGE_EXE} : {});
  const context = await browser.newContext();
  const a = await context.newPage();
  const b = await context.newPage();
  const errors = [];
  for (const page of [a,b]) page.on("pageerror", e => errors.push(e.message));
  await a.goto(base + "/#" + token);
  await b.goto(base);
  await waitText(a, "badge", "引擎未启动");
  await waitText(b, "badge", "引擎未启动");
  await Promise.all([a.click("#acquire"), b.click("#acquire")]);
  await waitText(b, "users", "2");
  await waitText(a, "badge", "本窗口已接入");
  const pid = await val(a, "pid");
  assert.equal(await val(b, "pid"), pid);
  assert(alive(pid));
  await listen(b);
  const original = await val(a, "active-path");
  const alternate = path.join(scratch, "harken_host.exe");
  fs.copyFileSync(original, alternate);
  await a.fill("#path", path.join(scratch,"missing","harken_host.exe"));
  await a.click("#save");
  await a.waitForSelector("#config-result.error");
  assert.equal(await val(a, "selected-path"), original);
  await a.fill("#path", alternate);
  await a.click("#save");
  await waitText(a, "selected-path", alternate);
  assert.equal(await val(a, "active-path"), original);
  assert.equal(await val(a, "pid"), pid);
  await a.click("#release");
  await waitText(a, "badge", "其他窗口使用中");
  await waitText(b, "users", "1");
  assert.equal(await val(b, "pid"), pid);
  // Freeze the renderer's JS timers; the browser owns WebSocket ping replies.
  const lifecycle = await context.newCDPSession(b);
  await lifecycle.send("Page.setWebLifecycleState", {state:"frozen"});
  await sleep(21500);
  assert(alive(pid));
  await lifecycle.send("Page.setWebLifecycleState", {state:"active"});
  await waitText(b, "badge", "本窗口已接入");
  await b.close();
  await until(() => !alive(pid), "Closing the final window left the Host alive");
  await a.click("#acquire");
  await waitText(a, "active-path", alternate);
  const next = await val(a, "pid");
  assert.notEqual(pid, next);
  await a.click("#release");
  await waitText(a, "badge", "引擎未启动");
  assert(!alive(next));
  await a.click("#acquire");
  await waitText(a, "badge", "本窗口已接入");
  const orphan = await val(a, "pid");
  bridge.kill();
  await until(() => !alive(orphan), "Bridge crash left its Host alive");
  const replacement = await startBridge();
  await a.goto(base + "/#" + replacement);
  await waitText(a, "selected-path", alternate);
  await waitText(a, "badge", "引擎未启动");
  const crashContext = await browser.newContext();
  const crashed = await crashContext.newPage();
  await crashed.goto(base + "/#" + replacement);
  await crashed.click("#acquire");
  await waitText(crashed, "badge", "本窗口已接入");
  const crashPid = await val(crashed, "pid");
  const devtools = await crashContext.newCDPSession(crashed);
  devtools.send("Page.crash").catch(() => {});
  await until(() => !alive(crashPid), "Renderer crash left its Host alive");
  const denied = await browser.newContext();
  const unauth = await denied.newPage();
  await unauth.goto(base);
  await waitText(unauth, "badge", "面板未连接");
  assert(await unauth.locator("#acquire").isDisabled());
  assert.deepEqual(errors, []);
  console.log("PASS shared PID, audition, invalid/next Host selection, frozen tab, last close/release, renderer and bridge crash, persistence, access gate");
}
run().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  for (const p of children) if (p.exitCode === null && !p.killed) p.kill();
  await sleep(250);
  fs.rmSync(scratch, {recursive:true, force:true, maxRetries:3});
});
