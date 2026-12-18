# Harken 引擎独立预览

[Workspace 的 26 个 Mod 与关窗行为](workspace-lifecycle.md)

在 Nuendo 中点 V 图标，会在原来的面板窗口里打开 VenusWorkspace。独立启动与 V 共用页面、设置入口和 Mod 安装清单。通过 V 打开时，Nuendo 工具可以使用现有 SKI 连接。已安装随附连接器时，可右键 V 选择自己的工作区。

双击 [VenusWorkspace.vbs](VenusWorkspace.vbs) 打开 VenusWorkspace。首次只有「设置」。在「设置 → Mod 管理」安装需要的顶栏项、页签或工具。工具按路径挂载，例如分别安装「工具」「Nuendo」「对齐」「音效组合对齐」，点「完成」，就能在对应分类里打开它。卸载父项会收起整个分支，装回后恢复原先选好的子项。安装记录保存在 `%LOCALAPPDATA%\VenusSound\Workspace\mods.sqlite3`。Workspace 使用本机 48967 端口。

关闭最后一个 Workspace 页面后，本地页面服务会在约 5 到 7 秒内退出。刷新、切页或留下另一个窗口均可继续使用。下次双击同一个启动器，原来安装的 Mod 仍在。Workspace 启动的 Harken Studio Web 也会随最后一个 Studio 页面退出；后台工程还有未保存的编辑时，会保留会话，重新打开 Studio Web 即可接着编辑和保存。

「Agent」「Venus 能力」「Nuendo 指令」「PLE」各自是一个一级 Mod。连接状态、图钉、执行日志和工程状态可分别安装。独立浏览器可以编辑 PLE 规则、使用配置好的 Agent 服务和查看日志。需要操作 Nuendo 工程或固定原生窗口时，使用 Nuendo 内的 V 面板。

首次使用飞书命名，在装有 VenusSKI 的电脑上，另行安装飞书连接器和原表选区工具。在飞书应用中登记回调地址 `http://127.0.0.1:46021/feishu/callback`，开通并发布 `wiki:node:read`、`sheets:spreadsheet` 和 `offline_access` 权限。在命名工具中粘贴带 `sheet=` 的工作表链接，填写自己的 App ID 和 App Secret，点「登录并读取」。使用「飞书原表命名」时，原表页面也需要登录。

新机器使用「Event 节点对齐」，需要另行安装 AudioCompute 音频计算后端。「Harken 导入编排」需要配套的 HarkenReceiver，「Unity 技能播放同步」还需要 SkillClock 和本机 Unity 工程路径。对应的安装说明随这些本机工具提供。

「工具 → 引擎」提供 Harken 引擎、随机容器播放器和 XY 演奏器。「工具 → 综合编辑」提供 声音设计草图和 Harken Studio Web。Nuendo 专用的对齐、批处理和编辑工具位于「工具 → Nuendo」。

首次使用随机容器、XY、声音设计草图或引擎页时，如果提示缺少 Python 包，双击 [Install Audio Dependencies.cmd](Install%20Audio%20Dependencies.cmd)，完成后点「重新连接」。安装器使用 `py -3`，把依赖放入当前用户的 `%LOCALAPPDATA%\VenusSound\Workspace\audio-python`。独立窗口和 V 面板都会自动使用这套环境。Harken Host、Studio 以及 Nuendo 专用工具按各自的安装说明配置。

若系统禁用了 Windows 脚本宿主，可双击 [Open Workspace.cmd](Open%20Workspace.cmd)。旧入口 [Open Engine.cmd](Open%20Engine.cmd) 也可使用。批处理窗口可能短暂出现，启动后会自动关闭。需要查看运行日志时，在本目录执行 `py -3 open_workspace.py`。读取或更改 Nuendo 工程时，从宿主的 V 图标进入。

在 **工具 → 引擎 → Harken 引擎** 点 **接入引擎 → 播放测试音**。Windows 默认输出设备会播放一段 0.75 秒的 440 Hz 测试音。切换到其他工具时，当前窗口继续持有引擎。

再次双击启动器可以打开第二个窗口。两个窗口点接入后，面板会显示同一个进程 PID，已接入窗口数为 2。关掉一个或者点 **释放引擎**，另一个仍然可用。最后一个接入者离开时，Host 退出。所有面板关闭约一分钟后，本机桥接程序也退出。

在 Nuendo 的 Harken 工具页面，切换到工作台工具或聚焦面板时会自动核对前后端版本；也可随时点顶部页签栏右侧的 **↻ 刷新工作台**，仅重载当前工作台视图而不影响 Agent、节点对齐或 PLE 等其他页签状态。仅修改前端静态资源时直接热刷工作台页面，不重启 Python 服务；后端更新时服务平滑结束在途请求并释放试听，窗口自动携新票据重连。

## XY 演奏器

打开 **工具 → 引擎 → XY 演奏器**。默认载入 2 秒无缝机械马达循环，直接按住演奏面板即可自动接入引擎并起声（也可先点 **接入引擎** 预热）。横向默认控制变速（左 0.5 倍、中央原速、右 2 倍），纵向默认控制低通截止频率，松手后按设定的恢复时间淡出。键盘支持在演奏区用空格按住、方向键移动。

顶栏右侧支持三种素材来源：点 **从 Nuendo 导入选中** 可直接读取宿主当前框选的音频 Event 裁剪段（单选作为整段素材，框选 2–16 段时自动拼接并生成 `R1..Rn` 选区）；点 **导入音频…** 选择本地单声道或立体声文件；点 **机械示例** 切回内置马达音。在波形上拖划范围或输入起止秒数可增删选区，多选区触发时自动避开上一次刚播过的片段。切到 **单次触发** 后，正常松手会让片段自然播完。

右侧常驻参数栏分为上下两块，所有修改实时生效并自动持久化到 `%LOCALAPPDATA%\VenusSound\EngineWeb\xy_performance\preset.json`（Nuendo 面板与独立浏览器互通，无需手点提交）：

1. **演奏预设与恢复时间**：提供「基础手感」「呼啸甩动（手势移速驱动增益与高频搁架）」「四象限空间音色」三组设计师预设。**循环松手淡出**全板共用，可用滑杆快速调节或精确输入 `0–10000` 毫秒；超过 120 毫秒的长淡出与增益共用 1 路通道。
2. **区域参数调制**：通过 `整板基础 + 2×2 四象限矩阵` 切换编辑范围，XY 面板四角同步显示各区覆盖摘要与高亮。每个区域仅展示当前启用的参数卡片，可绑定 **X 轴 / 区内 X、Y 轴 / 区内 Y、手势移速（velocity）、固定值** 或在象限内单独关闭某项，跨过十字中线时自动在窄平滑带内过渡以消除跳音。14 项声部参数（声音、空间、滤波、均衡）同一套配置最多启用 8 路，跨区重复使用只计一次。点 **恢复基础预设** 即可一键还原默认手感。

各窗口分别控制自己的演奏。使用相同素材、选区和参数组时可以一起演奏。切换到不同编排需等另一窗口的演奏结束。

## 声音设计草图

**工具 → 综合编辑 → 声音设计草图** 让设计师写下需求和听感，在画布上画出整体与分层的能量曲线，再交给 AI 选样。网页由 `SoundDesignKit/web` 提供，桥接程序通过 [声音设计接口](features/sound_design/api.py) 启动 SoundDesignKit 的工具进程来读写工程，和 AI 使用同一个工程目录。绘制阶段的规则见 [SoundDesignKit 说明](../SoundDesignKit/README.md)。更新后需要重开桥接程序：关闭所有面板约一分钟，或结束后台的 `pythonw bridge.py`，再重新打开。

[浏览器测试](tests/sounddesign.cjs) 用鼠标在真实页面上绘制、保存和确认，再读回工程核对曲线，并覆盖 Nuendo 面板使用的一次性票据入口。运行时用 `PYTHON` 指定装有 SoundDesignKit 依赖的 Python。

## 选择 Host 版本

[从源码构建 Harken Host 和试听工具](HARKEN_HOST.md#从源码构建) · [播放测试音](HARKEN_HOST.md#连接引擎并播放测试音)

在 **下次启动的 Host** 粘贴新版 `harken_host.exe` 的本机绝对路径，点 **保存路径**。页面显示该文件的构建版本。正在运行的版本、路径和 PID 始终显示在 **当前会话**。所有窗口释放引擎后，再次接入会启动已选文件。

新电脑试听需要支持 Remote v3 的 Harken Host。工作台会查找本机安装和 PATH，也支持用环境变量 `HARKEN_HOST` 指定文件。如果路径为空，在引擎页填写本机的 `harken_host.exe` 并保存。随机容器和 XY 试听还需同版本的 `packc.exe` 和兼容的 `make_world.exe`，可以放在 Host 旁。只有编译工具源码时才需要 Harken SDK。

## 工作台内置页面怎样使用引擎

以下接口供集成在引擎工作台内的页面使用。通过「导入 Mod」添加的网页在隔离环境里运行，只能申请 [Mod Host API](mod-sdk/README.md) 提供的工程操作。

工具脚本通过 `window.VenusHarken` 使用当前窗口的连接。用户接入引擎后，只有在 [AUDITION_TOOLS](workspace_engine.py) 中登记的工具才能调用 `audition()` 播放随附测试音。默认只登记了「Harken 引擎」。[跟着示例给工作区加一个播放按钮](mod-sdk/HARKEN.md)。

| 接口 | 行为 |
| --- | --- |
| `status()` | 读取当前状态。`mine` 表示本窗口已接入，`active` 描述正在运行的 Host，`selected` 描述下次启动的文件。 |
| `subscribe(listener)` | 立即提供状态快照，随后通知变化。连接尚未就绪或已断开时状态为 `null`。返回取消订阅的函数。 |
| `acquire()`、`release()` | 接入或释放整个窗口的使用权。由引擎设置页在用户操作时调用。 |
| `selectHost(path)` | 保存下次启动的 Host 路径。 |

切走或关闭工具页面时，只取消该页面的订阅。关闭工作台窗口时，它持有的连接和使用权一并释放。

## 运行时文件

独立入口通过 `open_workspace.py` 打开服务。Nuendo 使用已注册的 `ski_tool.py` 打开同一个服务，并取得只供当前 V 面板使用的一次性入口。加载引擎工具时才启动引擎连接。

~~~text
EngineWeb/
├─ workbench/
│  ├─ bridge.py              HTTP、WebSocket 和窗口连接
│  ├─ features.py            页面地址、嵌入入口和命令分发
│  └─ web/                   工作台容器与切页
├─ features/
│  ├─ engine_console/        Harken 设置页与测试音入口
│  ├─ random_container/      随机音效页面、规则、素材、播放和测试
│  ├─ xy_performance/        XY 演奏、选区、参数映射和回录测试
│  └─ sound_design/          工作台与独立 SoundDesignKit 的接口
├─ harken/                   共用 Host 管理、命名管道及编排工具
├─ assets/                   素材索引、剪辑包导入和来源管理
├─ fixtures/                 测试音及其生成源码
└─ tests/                    工作台、设备输出及跨功能测试

%LOCALAPPDATA%\VenusSound\EngineWeb\
  ├─ settings.json             用户保存的 Host 路径
  ├─ session.json              供本机启动器发现当前服务
  ├─ startup.log / bridge.log  服务启动与错误记录
  └─ host.log                  最近一次 Host 启动输出
~~~

新增玩法时，在 `features/<名称>/` 放置本功能的 `web/`、Python 接口和测试，在 `workbench/features.py` 登记页面和命令。完整 Venus 工具菜单沿用 `VenusSKI/Source/panel/`。声音设计草图直接加载 `SoundDesignKit/web/` 的页面，Kit 仍可独立使用。

网页与桥接通过 WebSocket 保持连接。切换标签时浏览器继续持有连接。显式释放或连接断开只撤销该窗口的使用权。桥接串行办理启动和退出，等待旧进程结束后才允许启动下一份。Windows Job Object 会在桥接进程异常退出时回收其 Host。当前 Host 的远程接口未提供关机命令，最后一次释放由桥接结束自己启动的进程。

开发机需要 Windows、CPython 3.10 或以上、`py -3` 启动器和可用的 Host。WebSocket 实现随目录附带，启动时无需联网。更新网页源码后刷新浏览器即可。刷新会释放原页面的连接，新页面可再次接入。

## 验证与复现

在运行中的面板都关闭、桥接退出后，执行 `node EngineWeb/tests/browser.cjs`。测试使用独立临时配置、Playwright Chromium 和真实 Host，支持用 `PLAYWRIGHT_CORE` 指定已安装的 Playwright 模块目录，用 `EDGE_EXE` 指定 Edge。设 `WASAPI_PROBE=1` 可通过已装有 NumPy 和 SoundCard 的 Python 检查默认设备回录中的 440 Hz 成分。只保留测量值。

试听素材由数学公式生成。开发者可针对 Host 对应版本的引擎头文件和 `HarkenCore.lib` 编译 [make_world.cpp](fixtures/make_world.cpp)，用 [build.py](fixtures/build.py) 配合该版本的 `packc.exe` 重新生成两个素材文件。日常使用直接读取已随附的文件。

随附依赖为 PyPI 的 `websockets-15.0.1-py3-none-any.whl`，许可证在包内的 `websockets-15.0.1.dist-info/LICENSE`。SHA-256 为 `f7a866fbc1e97b5c617ee4116daaa09b722101d4a3c170c787450ba409f9736f`。
