# 参与 VenusWorkspace 开发

## 做一个独立 Mod

按 [导入 Web Mod](README.md#导入-web-mod) 准备本地文件夹。读写 Nuendo 标记时，参考 [Host API 示例](EngineWeb/mod-sdk/README.md)，只声明需要的权限。用测试工程检查允许、取消授权和切换工程三种情况。

## 修改工作区

1. 在自己的检出中启动 `EngineWeb/VenusWorkspace.vbs`，打开「设置 → Mod 管理」启用相关工具。
2. 按 [检查本地改动](#检查本地改动) 运行相关测试。改动涉及 V 时，再从 Nuendo 右键 V 选择该检出。请分别记录模拟宿主与真实工程的结果。
3. 在提交说明中写明复现步骤、预期效果、验证结果和未覆盖的环境。不要提交凭据、私人路径、工程数据或无权分发的素材。

## 检查本地改动

在仓库根目录使用 PowerShell。准备好 Node.js、可通过 `python` 和 `py -3` 调用的 Python，以及 Microsoft Edge。运行覆盖音频工具的测试时，请先为测试使用的 Python 安装 [requirements.txt](EngineWeb/requirements.txt) 中的依赖。以下示例将浏览器测试依赖放在本机忽略目录。

~~~powershell
npm install --prefix .local/browser-tests --no-save playwright-core
$env:PLAYWRIGHT_CORE = (Resolve-Path .local/browser-tests/node_modules/playwright-core).Path
$env:EDGE_EXE = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
node EngineWeb/tests/workspace-windowless.cjs
node EngineWeb/tests/workspace-web-import.cjs
node EngineWeb/tests/workspace-mod-host.cjs
node EngineWeb/tests/workspace-matrix.cjs
~~~

- `workspace-windowless.cjs` 在 Windows 上验证无控制台启动、重复打开时复用服务、关闭最后一个页面后退出。测试使用独立的浏览器和数据目录。
- `workspace-web-import.cjs` 检查文件夹导入、移除、重启后的状态、换算器和缺少分类时的取消与确认。
- `workspace-mod-host.cjs` 用模拟宿主检查两个标记示例、授权、过期与取消。
- `workspace-matrix.cjs` 检查原有预装项是否齐全，并遍历发现的项目，验证启停、切换、跨窗口停用和重开。按[分类教程](EngineWeb/mod-sdk/EXTENDING.md#新建工具分类)新增分类后，可运行 `node EngineWeb/tests/workspace-matrix.cjs timing` 单独检查。自己的页面还需验证具体交互和结果。
- `node EngineWeb/tests/workspace-shared-mod.cjs` 从本地提交克隆两份工作区，检查浏览器与模拟 V 的工作区编号、导入工具共享和不同目录隔离。该测试需要 Git、PowerShell 7 和本机连接器的[构建环境](EngineWeb/install_ski_tool.ps1)。它读取已提交版本，不包含未提交修改。

## 可选的兼容性测试

- `node EngineWeb/tests/workbench-refresh.cjs` 需要包含历史提交 `0304b07` 的仓库，用 `WORKSPACE_LEGACY_REPOSITORY` 指向该检出。
- `node EngineWeb/tests/sounddesign.cjs` 使用声音设计制作 CLI。可用 `SOUND_DESIGN_KIT_CLI` 指定完整制作工具的 `cli.py`。

## 贡献许可

请确认你有权提交贡献。除非明确另行声明或另有协议，有意提交供本项目收录的贡献按 [Apache License 2.0 第 5 条](LICENSE) 处理。引入第三方代码或资源请标明来源、版本和许可，保留必要声明并更新 [第三方清单](THIRD_PARTY_NOTICES.md)。修改已有文件时请按许可要求显著标注改动。
