# VenusWorkspace

Copyright 2026 zhuqiming · [Apache-2.0](LICENSE) · [发布范围](OPEN_SOURCE_RELEASE_NOTICE.md) · [参与开发](CONTRIBUTING.md)

VenusWorkspace 是面向声音设计的本地工作区，包含 26 个预装 Mod，其中有 11 个工具页面。Windows 浏览器和 Nuendo 的 V 窗口使用同一份源码。首次打开只有左上角的 V 标识、标题和右侧的设置入口。

## 选择入口

| 你想做什么 | 从哪里开始 | 需要准备 |
| --- | --- | --- |
| 浏览工具、编辑 PLE 规则、试用自己的网页 Mod | 下方的独立启动步骤 | Windows x64 和 Python，无需 Nuendo |
| 开发一个可导入的工具 | [导入 Web Mod](#导入-web-mod)和 [Mod 开发示例](EngineWeb/mod-sdk/README.md) | 普通网页可以独立运行，读写工程需通过 V 授权 |
| 连接正在运行的 Nuendo | [Nuendo 的 V 入口](#nuendo-的-v-入口) | 另行安装 Nuendo 和配套 VenusSKI |
| 试听、编辑 Harken 工程 | [工具首次使用](#工具首次使用) | 相应的本机引擎或 Studio 工具 |

本仓库只提供 Web 工作区及配套脚本。原生 SKI、Harken 引擎和 Studio、AudioCompute、HarkenReceiver、SkillClock 及飞书连接器需另行获取。请只运行信任的工作区副本，切换整个工作区会使用该目录的本机脚本。

## 打开工作区

1. 在 Windows x64 上安装带 `py` 启动器的 Python 3.10 或以上版本。
2. 双击 [Open Workspace.cmd](EngineWeb/Open%20Workspace.cmd)。
3. 打开「设置 → Mod 管理」，勾选 All，点「完成」。也可以逐项启用「工具」、所属分类和需要的工具。再次打开会恢复自己的启用选择。

| 分类 | 可以做什么 |
| --- | --- |
| Nuendo | Event 节点对齐、音效组合对齐、缓动分布、飞书原表命名、Harken 导入编排和 Unity 技能播放同步。对宿主工程的读写需要已安装的 SKI。 |
| 引擎 | 在 Harken 引擎页设置 Host、播放测试音。在随机容器中导入本地音频，或用 XY 演奏器演奏内置马达和自己的素材。 |
| 综合编辑 | 在声音设计草图中绘制并保存需求，或在 Harken Studio Web 中打开自己的工程。 |

## Agent 隐私

- API Key 只在当前工作区窗口中保留，关闭或重载后需重新输入。设置页和 Agent 页共享本窗口密钥。切换自定义端点后请重新确认密钥。旧版本已保存的密钥不会自动导入或删除。使用旧版或其他来源的代码前，请先处理旧存储中的密钥。
- 默认只发送对话和系统提示。勾选「允许发送工程信息并操作 Nuendo」后，所选模型服务还可收到轨道名、类型、层级、事件数及工具结果，并可发起工程读写。权限切换会停止当前请求并开始新对话，已经发出的内容无法撤回。请先核对输入框上方的目标主机。
- 整份工作区包含本机脚本。只选择可信目录。导入的 Web Mod 仍按各自授权处理，与 Agent 的工程权限分开。
- Harken 导入编排需要单独安装支持改绑确认的 HarkenReceiver。原标记已不存在时，请核对新旧标记再确认写入。

## 导入 Web Mod

在「设置 → Mod 管理」点「导入 Mod」，选择包含 `mod.json` 的本地文件夹。导入会保存一份本机副本，不会修改源文件，也不会自动启用。首次启用后可在工具面板打开；「停用」保留管理列表中的条目；「移除」移走本机副本和登记，不删除原文件夹。修改了源文件后，可移除旧副本再导入。All 仅控制预装项。Mod 不随 Git 工作区共享。

文件夹最小内容是 `mod.json` 和 `index.html`：

```json
{"id":"example-web","name":"示例 Web 工具","parent":"editing","entry":"index.html"}
```

例如，`index.html` 可以只写 `<h1>我的 Web Mod</h1>`。

默认分类是「综合编辑」（`editing`），也可指定已有的工具分类。页面、普通脚本、样式和位图应放在同一文件夹，用相对路径引用。首版每个 Mod 最多 128 个文件、总计 4 MiB，不开放 Mod 的任意网络请求。普通 Web Mod 不接 Nuendo；需要读取选中循环标记或单条改名时，可使用 [Mod Host API v1](EngineWeb/mod-sdk/README.md)，每次都要在 Workspace 确认。

### 尝试标记预览

把 [marker-preview](EngineWeb/mod-sdk/examples/marker-preview) 文件夹复制到自己的开发目录，把 [workspace-host-client.js](EngineWeb/mod-sdk/workspace-host-client.js) 放到副本中，与 `mod.json` 同级。导入并启用副本。在独立浏览器里检查页面，在 V 中打开测试工程、选中循环标记，再从工具请求读取。取消授权时工具不会取得标记内容。

## 工具首次使用

- 打开音频工具时若提示缺少包，双击 [Install Audio Dependencies.cmd](EngineWeb/Install%20Audio%20Dependencies.cmd)。安装完成后在工具页点「重新连接」。依赖装在当前用户的 `%LOCALAPPDATA%\VenusSound\Workspace\audio-python`。
- 使用 Harken 试听时准备支持 Remote v3 的 `harken_host.exe`，在「引擎 → Harken 引擎」填写并保存路径，也可设置 `HARKEN_HOST`。随机容器和 XY 试听还需要配套的 `packc.exe` 和 `make_world.exe`，可放在 Host 旁。已有对应 Harken 源码和构建库时，可用 [build_preview_author.ps1](EngineWeb/harken/build_preview_author.ps1) 构建后者。
- 绘制和保存声音设计草图需要 Python 依赖。首次编辑 Studio 工程需安装带 `HarkenStudioCLI.exe` 的 Harken Studio，然后在页面选择自己的 `.hsp` 文件。[声音设计草图](SoundDesignKit/README.md) · [Harken Studio Web](HarkenStudioWeb/README.md)

编译预览工具时请用 `-Engine` 传入引擎源码根目录，或设置 `HARKEN_ENGINE_ROOT`。

工作区优先使用本机端口 48967。同时打开不同目录时，每份工作区使用自己的页面服务；再次打开同一目录会复用它。关掉最后一个工作区窗口后，页面服务会在几秒内退出。Mod 安装记录保存在 `%LOCALAPPDATA%\VenusSound\Workspace\mods.sqlite3`。


## Nuendo 的 V 入口

V 默认打开随 SKI 安装的工作区。把自己的 Fork 克隆到电脑后，可以按下面的顺序测试。

1. **先在浏览器测试。** 双击 Fork 里的 [Open Workspace.cmd](EngineWeb/Open%20Workspace.cmd)，直接打开这份代码。此时点 Nuendo 的 V，仍然打开随附版本。
2. **再在 Nuendo 测试。** 右键 V →「选择工作区…」，选中同时包含 `EngineWeb` 和 `VenusSKI` 的 Fork 根目录。下次打开 V 时生效。同一处 Mod 文案改动，现在可以从两个入口分别查看。之前安装的 Mod 继续可用。
3. **切回随附版本。** 右键 V →「使用随附工作区」，下次打开 V 就恢复随附版本。独立 Web 始终从你双击启动脚本的那份目录打开。

`EngineWeb/` 是工作区和引擎工具，`VenusSKI/Source/panel/` 是 Nuendo 面板的 Web 页面和浏览器端桥接脚本，`VenusSKI/workspace-mods/` 登记对应的 Mod。这里的 VenusSKI 目录仅随附 Web 端资源与调用适配。SKI 原生插件在独立仓库开发。飞书授权、工程、API Key 和本地缓存保存在使用者的电脑上。

`node EngineWeb/tests/workspace-matrix.cjs` 逐项检查所有 Mod 的安装、切换、卸载和重开。涉及早期版本的升级测试可用 `WORKSPACE_LEGACY_REPOSITORY` 指定含历史提交的检出，完整制作 CLI 的互操作测试可用 `SOUND_DESIGN_KIT_CLI` 指定其 cli.py。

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

前两项检查导入、移除和模拟宿主授权。最后一项检查 26 个预装项的启停和状态恢复。真实工程操作请另用测试工程验证。随附依赖的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
