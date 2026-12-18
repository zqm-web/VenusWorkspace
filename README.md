# VenusWorkspace

**VenusWorkspace 是一套可以自由扩展的 Web 工作区基础架构。** 你可以从空白工作区出发，决定界面上有哪些入口、怎样组织工具，以及要接入哪些软件。

每个扩展叫作一个 **Mod**。顶栏的「执行日志」、一个页签、一个分类，乃至分类里的每个工具，都可以是 Mod。工作区统一管理它们的加载、启停和切换。开发一个网页工具时，你只需写好自己的功能，告诉工作区把它放在哪里。其他人拿到你的 Mod，也能装进自己的工作区。

仓库里的声音设计工具展示了这套架构如何连接不同软件。比如，用「随机容器播放器」试听脚步声时，你可以在浏览器里选取本地文件，交给 Harken Host 播放。通过 VenusSKI 在 Nuendo 里打开同一份工作区，还可以把工程中选中的声音片段直接导入这个播放器。

[打开工作区](#打开工作区) · [做一个自己的工具](#导入-web-mod) · [扩展工作区架构](#扩展工作区架构) · [接入 Harken Host](#接入-harken-host) · [在 Nuendo 里使用](#nuendo-的-v-入口)

## 打开工作区

1. 在 Windows x64 上安装 [Python 3.10 或更高版本](https://www.python.org/downloads/windows/)，确保 `py -3 --version` 能显示版本号。
2. [下载 VenusWorkspace](https://github.com/zqm-web/VenusWorkspace/archive/refs/heads/main.zip)，解压整个文件夹，双击 `EngineWeb\Open Workspace.cmd`。浏览器会打开本机工作区。
3. 首次使用时，页面只有 V、标题和设置按钮。点右上角「⚙ → Mod 管理」，找到「PLE」（工程逻辑编辑器），点「启用」再点「完成」。打开新增的 PLE 页签，试着插入一条过滤条件。回到设置停用 PLE，页签就会消失。

工作区会记住你的选择。运行工作区和下面的网页工具示例都无需安装 Nuendo 或 Harken。

## 导入 Web Mod

做一个 **48 kHz 采样点换算器**。新建文件夹 `sample-counter`，把下面两个文件以 UTF-8 编码保存在里面。

**`mod.json`** 给工具起名，指定它放在「综合编辑」分类下，并告诉工作区打开哪个页面。

~~~json
{
  "id": "sample-counter",
  "name": "采样点换算",
  "parent": "editing",
  "entry": "index.html"
}
~~~

**`index.html`** 实现换算。你可以把这里换成自己的 HTML、CSS 和 JavaScript。

~~~html
<!doctype html>
<meta charset="utf-8">
<style>body { color-scheme: dark; background: #202226; color: white; font: 16px system-ui; padding: 1rem }</style>
<label>时长（毫秒） <input id="ms" type="number" min="0" step="any" value="10"></label>
<p>48 kHz 下对应 <output id="samples"></output> 个采样点</p>
<script>
  const ms = document.querySelector('#ms');
  const samples = document.querySelector('#samples');
  function update() {
    samples.value = ms.value && ms.validity.valid ? Math.round(ms.valueAsNumber * 48) : '—';
  }
  ms.addEventListener('input', update);
  update();
</script>
~~~

1. 打开「设置 → Mod 管理 → 导入 Mod」，选择整个 `sample-counter` 文件夹。
2. 在管理列表中依次启用「工具」「综合编辑」「采样点换算」，点「完成」。
3. 打开「工具」，搜索「采样点换算」并点开。把 10 毫秒改成 25 毫秒，结果会从 480 变成 1200。
4. 把这个文件夹发给同事，对方也能导入。工作区会保存一份本机副本。更新时，先在管理列表中移除旧副本，再导入改好的文件夹。移除不会删除原文件。

导入的 Web Mod 在隔离页面里运行。目前可添加到已有工具分类，每个文件夹最多 128 个文件、共 4 MiB。请用相对路径引用包内资源。页面不能任意联网、运行本机脚本或直接调用 Harken Host。

## 扩展工作区架构

导入 Web Mod 可以给已有分类添加工具。要定义新的分类、页签、顶栏按钮，或接入自己的本机服务，可以 Fork 本仓库，从源码扩展工作区。

### 给换算器建一个自己的分类

1. 在你的工作区源码里新建 `EngineWeb/workspace-mods/timing/mod.json`，写入下面这行内容。

   ~~~json
   {"id":"timing","name":"时间工具","kind":"category","parent":"tools"}
   ~~~

2. 关闭这份工作区的所有窗口，等几秒让本机服务退出，再双击 `EngineWeb\Open Workspace.cmd`。在「Mod 管理」里展开「工具」，就能看到「时间工具」。
3. 把上例中 `sample-counter/mod.json` 的 `parent` 从 `editing` 改为 `timing`。移除已导入的旧副本，重新导入文件夹，启用「工具」「时间工具」「采样点换算」。换算器就会出现在新分类下，原来的网页代码可以原样使用。

### 工作区如何组织 Mod

以随附的引擎工具为例，界面中的每一级都有自己的 `mod.json`。

~~~text
工具                       tab       tools
└── 引擎                   category  engine
    ├── Harken 引擎        tool      harken-engine
    ├── 随机容器播放器      tool      random-container
    └── XY 演奏器          tool      xy-performance
~~~

- 每个 Mod 用 `id` 标识自己，`kind` 决定它是顶栏项、页签、分组、分类还是工具，`parent` 指向上一级。对照[工具页签](EngineWeb/workspace/mods/tools/mod.json)、[引擎分类](EngineWeb/workspace-mods/engine/mod.json)和[随机容器播放器](EngineWeb/workspace-mods/random-container/mod.json)可以看到这条关系。
- 工作区只显示整条路径都已启用的工具。停用「引擎」会收起下面的工具，重新启用时会保留各自的选择。看到「等待父项挂载」时，沿树向上启用缺少的父项即可。「All」只控制预装项。
- [启动入口](EngineWeb/open_workspace.py)加载各模块，[注册表](EngineWeb/workspace/registry.py)读取 Mod 清单，[工作区页面](EngineWeb/workspace/web/workspace.js)根据启用状态组织界面。新增顶栏交互、页签或本机服务时，还要实现相应的界面和调用逻辑。可参考[引擎工具接入](EngineWeb/workbench/workspace_mods.py)和 [Nuendo 面板接入](VenusSKI/workspace_adapter.py)。

[各个 Mod 的行为](EngineWeb/workspace-lifecycle.md) · [参与开发](CONTRIBUTING.md) · [检查本地改动](#检查本地改动)

## 接入 Harken Host

Harken Host 在本机运行音频引擎，负责播放测试音、随机容器和 XY 演奏器的声音。这些试听功能可以在独立浏览器里使用。

### 去哪里获取

- [查看 Harken Host 源码](https://github.com/xindong/harken-studio/tree/HarkenStudio-0.9.4/HarkenEngine/Tool/Host)或[下载已验证的 0.9.4 源码 ZIP](https://github.com/xindong/harken-studio/archive/refs/tags/HarkenStudio-0.9.4.zip)。[官方发布页](https://github.com/xindong/harken-studio/releases)上 0.9.1 至 0.10.1 的六个 Windows 包均未附带 `harken_host.exe`。目前未找到官方单独提供的 Host 可执行文件。没有现成文件时，可按下方折叠说明从源码构建。
- [Harken Studio 官网](https://harkenstudio.xd.com/)和[中文教程](https://harkenstudio.xd.com/tutorial/zh/index.html)介绍如何安装和使用 Studio。要在工作区里编辑 `.hsp` 工程，请安装带 `HarkenStudioCLI.exe` 的版本，再按 [Harken Studio Web 使用说明](HarkenStudioWeb/README.md)打开工程。这个 CLI 不能代替 Host。

### 连接引擎并播放测试音

1. 首次使用音频工具时，双击 `EngineWeb\Install Audio Dependencies.cmd` 安装 Python 依赖。如果工具页已经打开，安装完成后点「重新连接」。这个脚本只安装 Python 包。
2. 在「设置 → Mod 管理」依次启用「工具」「引擎」「Harken 引擎」，点「完成」。回到「工具」，搜索并打开「Harken 引擎」。
3. 在「下次启动的 Host」填入 `harken_host.exe` 的完整路径，点「保存路径」，再点「接入引擎」。工作区会启动 Host。「当前会话」显示「本窗口已接入」和进程 PID 后，点「播放测试音」，应能从 Windows 音频输出听到一声短音。
4. 如果要换版本，先保存新路径。等所有已接入的窗口都点过「释放引擎」后，再接入并核对「运行文件」。

### 试听自己的素材

Host 需要支持 Remote v3 并能读取工作区使用的素材格式。若能接入却无法播放测试音，请先核对 Host 版本。下面两个工具还需要配套的 `packc.exe` 和 `make_world.exe`。把两者放到 `harken_host.exe` 旁边，或把其中的 `make_world.exe` 放到 `EngineWeb\harken\bin`。在「设置 → Mod 管理 → 工具 → 引擎」下启用想用的 Mod。

- 打开「随机容器播放器」，点「本地文件…」，选择几段 WAV、FLAC 或 OGG，点「播放容器」。例如，导入三段不同的脚步声，连续触发几次听听组合效果。
- 打开「XY 演奏器」，点「机械示例」，按住演奏面板。左右移动改变速度，上下移动改变低通截止频率，松手后声音淡出。点「导入音频…」可以换成自己的素材。

<details>
<summary>开发者可从公开源码构建 Host 和两个试听工具（Windows x64）</summary>

下列步骤使用同一个 [0.9.4 标签](https://github.com/xindong/harken-studio/tree/HarkenStudio-0.9.4)。准备 Git、Python、CMake 3.25+、Ninja，以及 Visual Studio 2022 的 MSVC x64、C++ Clang 工具和 Windows SDK。详见[上游构建环境](https://github.com/xindong/harken-studio/blob/HarkenStudio-0.9.4/README.zh-CN.md)。

在 VenusWorkspace 根目录打开 PowerShell。下面的命令会在旁边创建 `harken-studio` 目录。已解压该标签源码的读者可以把源码根目录放在同一位置并跳过第一行。

~~~powershell
git clone --depth 1 --branch HarkenStudio-0.9.4 https://github.com/xindong/harken-studio.git ..\harken-studio
Push-Location ..\harken-studio
cmake --preset windows-release -B build-nc -DHARKEN_BUILD_CORE=ON -DHARKEN_BUILD_TOOLS=ON
cmake --build build-nc --config RelWithDebInfo --target harken_host harken_packc --parallel 8
Pop-Location
(Resolve-Path ..\harken-studio\build-nc\bin\RelWithDebInfo\harken_host.exe).Path
~~~

最后一行输出的路径可以直接填到「Harken 引擎」。同一目录里还有 `packc.exe`。只想播放测试音可以到这里结束。

继续构建 `make_world.exe` 时，0.9.4 的[属性表](https://github.com/xindong/harken-studio/blob/HarkenStudio-0.9.4/HarkenEngine/Source/Runtime/core/include/harken/core/generated/harken_playable_property_runtime.g.h)用枚举表示循环次数和 3D 开关。下面的命令只在本次编译中补上[预览工具](EngineWeb/fixtures/make_world.cpp)使用的对应宏。请在同一个 PowerShell 窗口中运行。

~~~powershell
$compat = Join-Path $PWD 'EngineWeb\harken\bin\host-094.h'
New-Item -ItemType Directory -Force 'EngineWeb\harken\bin' | Out-Null
@'
#define HK_PACK_PROPERTY_LOOP_COUNT 4u
#define HK_PACK_PROPERTY_SPATIAL_IS3D_ENABLED 11u
#define HK_PACK_PROPERTY_BIT(id) (1ULL << ((id) - 1u))
'@ | Set-Content -LiteralPath $compat -Encoding ASCII
$oldCL = $env:CL
try {
    $env:CL = '/FI"' + $compat + '"'
    .\EngineWeb\harken\build_preview_author.ps1 -Engine ..\harken-studio
} finally {
    $env:CL = $oldCL
}
~~~

生成的 `EngineWeb\harken\bin\make_world.exe` 会由工作区自动找到。也可用 `HARKEN_HOST` 提供默认 Host 路径，用 `HARKEN_WORLD_AUTHOR` 指定预览工具路径。

</details>

## Nuendo 的 V 入口

独立浏览器和 Nuendo 的 V 窗口可以使用同一份工作区。要访问当前工程，需要另行安装 Nuendo 和配套的原生 VenusSKI 插件。仓库里的 `VenusSKI/` 只包含面板网页、Mod 定义和适配代码。

### 给 Web Mod 增加工程操作

[Mod Host API v1](EngineWeb/mod-sdk/README.md) 允许导入的 Web Mod 读取选中的循环标记，或为单个循环标记改名。每次操作都要在工作区里确认。可以先试试[只读预览示例](EngineWeb/mod-sdk/examples/marker-preview)。

1. 复制 `marker-preview` 文件夹，把 [workspace-host-client.js](EngineWeb/mod-sdk/workspace-host-client.js) 放到副本里，与 `mod.json` 同级。
2. 在当前工作区中导入副本，启用「工具」「综合编辑」和「SDK 循环标记预览」。浏览器中可以检查页面。
3. 在 Nuendo 测试工程里选中循环标记，从 V 打开该工具并请求读取。允许后才能看到标记内容。

### 在 V 中使用自己的工作区

1. 先把自己的 Fork 克隆到电脑上，双击其中的 [Open Workspace.cmd](EngineWeb/Open%20Workspace.cmd)，直接打开这份代码。此时点 Nuendo 的 V，仍然打开随附版本。
2. 在 Nuendo 中右键 V →「选择工作区…」，选中同时包含 `EngineWeb` 和 `VenusSKI` 的 Fork 根目录。下次打开 V 时生效。预装项沿用本机的启用记录。自行导入的 Web Mod 只在导入时选用的那份工作区中可用。
3. 需要切回时，右键 V →「使用随附工作区」，下次打开 V 就恢复随附版本。独立 Web 始终从你双击启动脚本的那份目录打开。

选择整个工作区会运行该目录的本机脚本，请只选择可信的副本。

## 其他工具和本机设置

- [声音设计草图](SoundDesignKit/README.md)可以绘制和保存需求，使用前按上文安装 Python 音频依赖。
- Event 节点对齐、Harken 导入编排、Unity 技能播放同步和飞书原表命名还需要各自的[配套工具或配置](EngineWeb/README.md)。Harken 导入编排需要支持改绑确认的 HarkenReceiver。原标记已不存在时，请核对新旧标记再确认写入。
- 工作区优先使用本机端口 48967。再次打开同一目录会复用页面服务，关闭最后一个窗口后，服务会在几秒内退出。Mod 记录保存在 `%LOCALAPPDATA%\VenusSound\Workspace\mods.sqlite3`，音频依赖安装在 `%LOCALAPPDATA%\VenusSound\Workspace\audio-python`。

## Agent 隐私

- API Key 只在当前工作区窗口中保留，关闭或重载后需重新输入。设置页和 Agent 页共享本窗口密钥。切换自定义端点后请重新确认密钥。旧版本已保存的密钥不会自动导入或删除。使用旧版或其他来源的代码前，请先处理旧存储中的密钥。
- 默认只发送对话和系统提示。勾选「允许发送工程信息并操作 Nuendo」后，所选模型服务还可收到轨道名、类型、层级、事件数及工具结果，并可发起工程读写。切换权限会停止当前请求并开始新对话，已经发出的内容无法撤回。请先核对输入框上方的目标主机。
- Agent 的工程权限和导入的 Web Mod 的逐次授权相互独立。

## 检查本地改动

在仓库根目录使用 PowerShell。准备好 Node.js、可通过 `python` 和 `py -3` 调用的 Python，以及 Microsoft Edge。以下示例将浏览器测试依赖放在本机忽略目录。

~~~powershell
npm install --prefix .local/browser-tests --no-save playwright-core
$env:PLAYWRIGHT_CORE = (Resolve-Path .local/browser-tests/node_modules/playwright-core).Path
$env:EDGE_EXE = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
node EngineWeb/tests/workspace-web-import.cjs
node EngineWeb/tests/workspace-mod-host.cjs
node EngineWeb/tests/workspace-matrix.cjs
~~~

前两项检查导入、移除和模拟宿主授权。最后一项检查 26 个预装项的启停和状态恢复。真实工程操作请另用测试工程验证。

涉及早期版本的升级测试可用 `WORKSPACE_LEGACY_REPOSITORY` 指定含历史提交的检出。完整制作 CLI 的互操作测试可用 `SOUND_DESIGN_KIT_CLI` 指定其 cli.py。

## 许可证

Copyright 2026 zhuqiming · [Apache-2.0](LICENSE) · [发布范围](OPEN_SOURCE_RELEASE_NOTICE.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [参与开发](CONTRIBUTING.md)
