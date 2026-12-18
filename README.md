# VenusWorkspace

**VenusWorkspace 是一套可以自由扩展的 Web 工作区基础架构。** 顶栏按钮、页签、分类和工具都是可以单独启停的扩展，称为 Mod。你可以从空白工作区开始，按自己的工作流程组合它们。

比如，你写了一个采样点换算器，同事写了一个节拍计算器。交换工具文件夹后，你们可以把两个工具都导入「综合编辑」，也可以新建「时间工具」分类。工作区负责生成导航、按需加载页面、切换时保留页面状态，并记住每个人启用的工具。

## 选择扩展方式

| 你要做什么 | 如何实现 | 示例 |
| --- | --- | --- |
| 添加并分享一个网页工具 | 用 `mod.json` 声明名称、分类和入口，用 HTML、CSS、JavaScript 实现功能 | [采样点换算](#导入-web-mod) |
| 让网页工具操作 Nuendo 的循环标记 | 在清单里声明权限，用 Mod Host API 请求读取选中标记或给单条标记改名。每次操作由用户确认 | [预览标记和改名](#nuendo-的-v-入口) |
| 用 Harken Host 开发播放工具 | 在工作区源码中注册工具页，复用当前窗口的引擎连接 | [接入 Host](#接入-harken-host) · [添加播放按钮](EngineWeb/mod-sdk/HARKEN.md) |
| 定制工作区本身，或接入本机软件 | 修改工作区源码。用清单定义界面结构，用 Python 模块提供本机功能 | [新建分类](#扩展工作区架构) · [检测本机 FFmpeg](EngineWeb/mod-sdk/EXTENDING.md#接入本机功能) |

## 打开工作区

1. 在 Windows x64 上安装带启动器的 [Python 3.10 或更高版本](https://www.python.org/downloads/windows/)，确保 `py -3 --version` 能显示版本号。
2. [下载 VenusWorkspace ZIP](https://github.com/zqm-web/VenusWorkspace/archive/refs/heads/main.zip)，解压后双击 `EngineWeb\VenusWorkspace.vbs`，浏览器会打开本机工作区。无需保留命令行窗口。关闭最后一个工作区页面后，本机服务会自动退出。
3. 首次打开只有 V、标题和设置按钮。点右上角「⚙ → Mod 管理」，从这里启用预装项或导入自己的工具。

工作区和下面的换算器都可以独立运行，无需 Nuendo 或 Harken。

## 导入 Web Mod

1. 打开「设置 → Mod 管理 → 导入 Mod」，选择解压后的 `EngineWeb\mod-sdk\examples\sample-counter` 文件夹。
2. 依次启用「工具」「综合编辑」「采样点换算」，点「完成」。打开「工具」，搜索并点开「采样点换算」。
3. 保持 48 kHz，把时长从 10 毫秒改成 25 毫秒，结果会从 480 变成 1200 个采样点。

要做自己的工具，复制[示例文件夹](EngineWeb/mod-sdk/examples/sample-counter)，换一个唯一的 `id` 和显示名称 `name`，再改 [index.html](EngineWeb/mod-sdk/examples/sample-counter/index.html)。工作区根据 [mod.json](EngineWeb/mod-sdk/examples/sample-counter/mod.json) 把工具放到指定分类。

~~~json
{
  "id": "sample-counter",
  "name": "采样点换算",
  "parent": "editing",
  "entry": "index.html"
}
~~~

**分享时发送整个文件夹。** 对方导入后得到一份本机副本。更新时，在「Mod 管理」移除旧副本后再导入，原文件夹会保留。导入的页面在隔离环境中运行，不能直接调用本机脚本或 Harken Host。[文件格式、大小和命名限制](EngineWeb/mod-sdk/EXTENDING.md#准备分享文件夹)

## 扩展工作区架构

「工具 → 综合编辑 → 采样点换算」的每一级都是一个 Mod。`id` 标识自己，`parent` 指向上一级。启用整条路径后工具才会出现。停用父项会收起整个分支，子项的启用选择仍会保留。「All」只控制预装项。

试着[新建「时间工具」分类](EngineWeb/mod-sdk/EXTENDING.md#新建工具分类)，把换算器的 `parent` 从 `editing` 改为 `timing`。重新导入后，同一份网页就能挂在新分类下。收到工具的人如果没有这个分类，可以选择「导入到综合编辑」，也可以取消。

[查看各个 Mod 的行为](EngineWeb/workspace-lifecycle.md) · [扩展工作区源码](EngineWeb/mod-sdk/EXTENDING.md) · [参与开发](CONTRIBUTING.md)

## Nuendo 的 V 入口

需要另行安装 Nuendo 和原生 VenusSKI 插件。本仓库提供面板网页和适配代码。

1. **先选工作区。** V 默认打开随附版本。要与浏览器共用工具，右键 V →「选择工作区…」，选择同时包含 `EngineWeb` 和 `VenusSKI` 的根目录，再打开 V。只选择可信目录，工作区会运行其中的本机脚本。
2. 在两边的「设置 → Mod 管理」核对「工作区编号」。导入的工具按目录保存。只想在 V 中使用，也可以直接在 V 里导入。
3. 从 `EngineWeb\mod-sdk\examples` 导入 [marker-preview](EngineWeb/mod-sdk/examples/marker-preview)，启用「工具」「综合编辑」「SDK 循环标记预览」。在 Nuendo 测试工程选中循环标记，打开工具，点「读取选中的循环标记」并确认授权。

[单条改名示例](EngineWeb/mod-sdk/examples/marker-rename) · [Mod Host API v1](EngineWeb/mod-sdk/README.md)。右键 V →「使用随附工作区」可以切回默认版本。

## 接入 Harken Host

[Harken 官方仓库](https://github.com/xindong/harken-studio)提供 [Harken Host 源码](https://github.com/xindong/harken-studio/tree/main/HarkenEngine/Tool/Host)和[构建说明](https://github.com/xindong/harken-studio/blob/main/README.zh-CN.md)。Host 可以[独立播放 Pack](https://github.com/xindong/harken-studio/blob/main/HarkenEngine/Tool/Host/README.md)，也可以用 `remote-serve` 接收外部程序的控制命令。接口定义和 Python 客户端见 [HostControl](https://github.com/xindong/harken-studio/tree/main/HarkenEngine/Tool/HostControl)。

在 VenusWorkspace 里，工作区负责启动和管理本机 Host，多个工具可以共用同一个引擎。

- **第一次试听**　按[兼容版本和构建步骤](EngineWeb/HARKEN_HOST.md)准备 `harken_host.exe`。打开「工具 → 引擎 → Harken 引擎」，保存路径，点[接入引擎 → 播放测试音](EngineWeb/HARKEN_HOST.md#连接引擎并播放测试音)。
- **[试听自己的素材](EngineWeb/HARKEN_HOST.md#试听自己的素材)**　用「随机容器播放器」组合脚步声，或用「XY 演奏器」实时控制转速和滤波。可选取本地文件，在 V 中也可从 Nuendo 导入片段。
- **[开发自己的引擎工具](EngineWeb/mod-sdk/HARKEN.md)**　在源码中注册工具页，复用 `window.VenusHarken` 调用引擎。通过「导入 Mod」添加的普通网页无法直接调用 Host。

## 编辑 Harken Studio 工程

从 [Studio 官网](https://harkenstudio.xd.com/)下载安装 Harken Studio，按[中文教程](https://harkenstudio.xd.com/tutorial/zh/index.html)学习工程编辑。要在工作区中打开 `.hsp` 工程，参见 [Harken Studio Web](HarkenStudioWeb/README.md)。

## 相关文档

[声音设计草图](SoundDesignKit/README.md) · [其他工具与本机依赖](EngineWeb/README.md) · [Agent 隐私和本机数据](EngineWeb/PRIVACY.md) · [检查本地改动](CONTRIBUTING.md#检查本地改动)

## 许可证

Copyright 2026 zhuqiming · [Apache-2.0](LICENSE) · [发布范围](OPEN_SOURCE_RELEASE_NOTICE.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
