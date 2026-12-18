# 给工作区加一个播放按钮

如果你在写独立程序，可以直接参考 Harken 官方的 [Host 启动参数](https://github.com/xindong/harken-studio/blob/main/HarkenEngine/Tool/Host/Main.cpp)、[HostControl Python 客户端](https://github.com/xindong/harken-studio/blob/main/HarkenEngine/Tool/HostControl/remote_client.py)和[命令表](https://github.com/xindong/harken-studio/blob/main/HarkenEngine/Tool/HostControl/wire/harken_wire_table.json)。这些链接指向上游主分支，开发时请对照所用 Host 的版本。

在 VenusWorkspace 里可以复用当前窗口的引擎连接。下面给「工具 → 引擎」添加一个「测试音按钮」，点击后播放随附的 440 Hz 测试音。示例修改你自己的工作区源码，适用于受信任的内置工具。通过文件夹导入的 Web Mod 在隔离环境里运行，申请 [Mod Host API](README.md) 权限也不会获得 Harken 引擎连接。

## 1. 注册工具页

先按[接入说明](../HARKEN_HOST.md)确认「Harken 引擎」能播放测试音，然后关闭这份工作区的所有窗口。以下路径都相对于 `EngineWeb/`。

新建 `workspace-mods/tone-check/mod.json`，让工具出现在「引擎」分类下。

~~~json
{
  "id": "tone-check",
  "name": "测试音按钮",
  "kind": "tool",
  "parent": "engine",
  "page": "tone-check",
  "localFrames": true
}
~~~

在 [workbench/workspace_mods.py](../workbench/workspace_mods.py) 的 `TOOLS` 字典中添加一行 `"tone-check": "/tone-check/embedded.html",`。再把下面这项放到 [workbench/features.py](../workbench/features.py) 的 `PAGES = (` 后面，注册页面和脚本的地址。

~~~python
    Page("tone-check", "测试音按钮", "/tone-check/embedded.html",
         FEATURES / "tone_check/web", {
             "/tone-check/embedded.html": "index.html",
             "/tone-check/app.js": "app.js"}),
~~~

在 [workspace_engine.py](../workspace_engine.py) 中，把 `"tone-check"` 同时加入 `PLAYBACK_TOOLS` 和 `AUDITION_TOOLS` 两个集合。前者用于判断当前窗口是否还在使用引擎，后者允许这个工具申请播放测试音的临时凭据。

## 2. 写页面和播放逻辑

新建 `features/tone_check/web/index.html`。工作区加载页面时会把第一个脚本地址替换成[引擎客户端](../workbench/web/workspace-engine-client.js)，自动建立连接。

~~~html
<!doctype html>
<meta charset="utf-8">
<title>测试音按钮</title>
<script defer src="/panel/js/browser-workspace.js"></script>
<script defer src="/tone-check/app.js"></script>
<button id="play">播放测试音</button>
<output id="result"></output>
~~~

新建 `features/tone_check/web/app.js`。先检查当前窗口是否已接入，接入后再触发播放。

~~~js
const engine = window.VenusHarken;
const play = document.querySelector('#play');
const result = document.querySelector('#result');

play.onclick = async () => {
  play.disabled = true;
  try {
    const state = await engine.status();
    if (!state.mine) {
      result.textContent = '请先在本窗口的「Harken 引擎」点「接入引擎」。';
      return;
    }
    const {voice, firing} = await engine.audition();
    result.textContent = 'voice=' + voice + ' firing=' + firing;
  } catch (error) {
    result.textContent = error.message;
  } finally {
    play.disabled = false;
  }
};
~~~

## 3. 验证

1. 重新打开工作区，在「设置 → Mod 管理」启用「工具 → 引擎」下的「Harken 引擎」和「测试音按钮」，点「完成」。
2. 打开「测试音按钮」并点击按钮。尚未接入时，页面应提示先接入引擎。
3. 在同一窗口打开「Harken 引擎」，点「接入引擎」，再切回「测试音按钮」点击播放。应听到一声短音，并看到 Host 返回的 `voice` 和 `firing` 编号。

切换页面时保留连接。`release()` 会释放整个窗口的引擎使用权，同一窗口的其他工具也会受影响。

## 4. 换成自己的声音

`audition()` 只播放随附测试音。先按[试听自己的素材](../HARKEN_HOST.md#试听自己的素材)准备配套工具，再按需要选择调用方式。

- **组合多段素材**　用 `engine.randomContainer('importFiles', {mode: 'append'})` 选择本地文件，等待导入完成后用 `engine.randomContainer('play')` 触发播放。[查看随机容器操作](../features/random_container/api.py)
- **实时控制声音**　参考 [XY 演奏器](../features/xy_performance/api.py)调用 `engine.xyPerformance(op, args)`。按下、移动、松开依次使用 `begin`、`move`、`end`，同一次手势沿用同一个 `gestureId`。
- **接入新的引擎命令**　从[网页客户端](../workbench/web/workspace-engine-client.js)跟到[服务端分发](../workbench/bridge.py)，再看[引擎进程管理](../harken/engine.py)和[与 Host 通信的实现](../harken/host_wire.py)。先确认当前 Host 支持目标命令，再向页面开放所需的操作。
