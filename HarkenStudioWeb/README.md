# Harken Studio Web

在 Workspace 中打开「Harken Studio Web」，可以查看和编辑 Harken 音频工程的对象、属性、素材、事件与平台。点「保存工程」将修改写入所选工程文件。

## 首次使用

1. 在 Windows 上安装 Harken Studio。它提供网页使用的命令行工具 `HarkenStudioCLI.exe`。
2. 可在 Harken Studio 新建工程。网页里点「更换工程」，输入已有 .hsp 文件或工程文件夹的完整路径。一个文件夹中有多个工程时请指定文件。
3. 网页保存成功打开的工程路径。工程有未保存修改时，先保存再切换。

页面从 Studio 标准安装目录或 PATH 查找 CLI。自定义安装位置可将 `HARKEN_STUDIO_CLI` 设为 CLI 的完整路径，再打开 Workspace。Studio 已打开该工程时，网页连接到对应实例。工程未打开时，CLI 会为该工程创建独立会话。

## 单独运行

从源码根目录运行 `python HarkenStudioWeb/server.py`，打开 [本机网页](http://127.0.0.1:49291/)。可用 `--settings` 指定用于记住工程选择的 JSON 文件，或用 `--port` 更换端口。

`tests/review.cjs` 在临时工程中实际新建对象、调整属性、导入音频，并在保存后重开回读。需要 Harken Studio CLI、Edge 和 playwright-core，可用 `PLAYWRIGHT_CORE` 指定测试驱动。运行 `python HarkenStudioWeb/tests/workspace_idle.py` 可核对工程会话在关闭网页后的退出与未保存保护。
