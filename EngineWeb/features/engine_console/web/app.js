"use strict";
const element = id => document.getElementById(id);
const text = (id, value) => { element(id).textContent = value; };
const engine = window.VenusHarken;
let state, busy = false, dirty = false;
const messages = {
  acquire: "正在接入引擎…", release: "正在释放…",
  audition: "正在播放 440 Hz 测试音…", select: "正在检查文件…"
};

function feedback(id, message, error = false) {
  element(id).classList.toggle("error", error);
  text(id, message);
}

function draw() {
  const active = state?.active;
  const mine = Boolean(state?.mine);
  const badge = !state ? "面板未连接" : mine ? "本窗口已接入" : active ? "其他窗口使用中" : "引擎未启动";
  text("badge", badge);
  element("badge").classList.toggle("on", mine);
  text("version", active?.version || "—");
  text("rate", active ? (active.rate / 1000) + " kHz" : "—");
  text("users", state ? String(state.users) : "—");
  element("runtime").hidden = !active;
  text("pid", active?.pid || "");
  text("active-path", active?.path || "");
  text("active-build", active?.build || "");
  text("hint", mine ? "测试音通过引擎播放到 Windows 音频输出。"
    : active ? "接入后，本窗口将与其他窗口共用这份引擎。"
    : state && !state.selected.build ? "请在下方填写本机 harken_host.exe 的完整路径，保存后接入。"
    : "点「接入引擎」启动 Host。最后一个窗口释放后，Host 自动退出。");
  if (state) {
    text("selected-build", state.selected.build || state.selected.error);
    text("selected-path", state.selected.path);
    if (!dirty) element("path").value = state.selected.path;
  }
  element("acquire").disabled = !state || mine || busy || (!active && !state.selected.build);
  element("audition").disabled = element("release").disabled = !mine || busy;
  element("save").disabled = !state || busy || !dirty;
}

async function send(action) {
  if (!engine || !state || busy) return;
  busy = true;
  const result = action === "select" ? "config-result" : "feedback";
  feedback(result, messages[action]);
  draw();
  try {
    if (action === "select") {
      await engine.selectHost(element("path").value);
      dirty = false;
      feedback(result, "路径已保存，下次启动引擎时使用。");
    } else if (action === "audition") {
      await engine.audition();
      feedback(result, "测试音播放完毕。");
    } else if (action === "release") {
      const after = await engine.release();
      feedback(result, after.active ? "本窗口已释放，其他窗口继续使用。" : "本窗口已释放，Host 已退出。");
    } else {
      await engine.acquire();
      feedback(result, "本窗口已接入。");
    }
  } catch (error) {
    feedback(result, error.message, true);
  } finally {
    busy = false;
    draw();
  }
}
element("acquire").onclick = () => send("acquire");
element("audition").onclick = () => send("audition");
element("release").onclick = () => send("release");
element("settings").onsubmit = event => { event.preventDefault(); send("select"); };
element("path").oninput = () => { dirty = true; feedback("config-result", ""); draw(); };
if (engine) {
  const unsubscribe = engine.subscribe((next, error, action) => {
    if (error) feedback("feedback", error, true);
    else if (state?.mine && !next?.mine && action !== "release")
      feedback("feedback", "与引擎的连接已结束，可重新接入。", true);
    state = next;
    draw();
  });
  window.addEventListener("pagehide", unsubscribe, {once:true});
} else {
  draw();
  feedback("feedback", "请刷新整个工作台以加载引擎连接。", true);
}
