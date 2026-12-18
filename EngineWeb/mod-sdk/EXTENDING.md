# 开发和分享 Mod

[返回工作区首页](../../README.md) · [Nuendo 标记接口](README.md)

## 准备分享文件夹

先复制 [sample-counter](examples/sample-counter)，保留根目录的 `mod.json`，用自己的 HTML、CSS 和 JavaScript 替换页面。这个文件夹就是交付给对方的内容。导入时会复制整个文件夹，包括页面没引用的文件。把说明文档、素材源文件和构建目录放在外面。

| 清单字段 | 如何填写 |
| --- | --- |
| `id` | 唯一标识，1 至 64 个字符，以小写英文字母开头，只用小写英文字母、数字和连字符。复制示例做新工具时换一个 ID。 |
| `name` | 显示名称，最多 80 个字符，可以写中文。 |
| `entry` | 包内实际存在的 HTML 文件路径，如 `index.html`。 |
| `parent` | 工具分类 ID。省略时使用 `editing`。 |
| `kind` | 通过文件夹导入的 Mod 只支持 `tool`，可以省略。 |
| `description`、`order` | 可选的工具说明与排序整数。 |
| `hostApi` | 仅在需要请求 [Nuendo 标记操作](README.md)时声明。 |

包内文件名和子目录名以英文字母或数字开头，其余字符可用英文字母、数字、点、下划线和连字符。每段最多 64 个字符，完整相对路径最多 240 个字符。不要使用空格、中文文件名或只靠大小写区分文件。

- 除根目录的 `mod.json` 外，支持 `.html`、`.css`、`.js`、`.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`。多放一个 `README.md`、WAV、SVG 或其他 JSON 也会导致导入失败。
- 最多 128 个文件、合计 4 MiB。用相对路径引用包内资源。页面在隔离环境运行，不能任意访问网络或本机服务。
- 导入后默认停用。更新同一 ID 时，先在「Mod 管理」移除旧副本，再导入新文件夹。[导入校验源码](../workspace/web_mods.py)

## 新建工具分类

要把换算器放进自己定义的「时间工具」，可以修改本机工作区源码。想把整套工作区分发给团队，也可以在自己的 Fork 里做。

1. 在工作区根目录新建 `EngineWeb/workspace-mods/timing/mod.json`，以 UTF-8 保存下面的内容。

   ~~~json
   {"id":"timing","name":"时间工具","kind":"category","parent":"tools"}
   ~~~

2. 关闭这份工作区的所有窗口，等待本机服务退出，再双击 `EngineWeb\VenusWorkspace.vbs`。进入「设置 → Mod 管理」，展开「工具」查看「时间工具」。
3. 复制 [sample-counter](examples/sample-counter)，把副本中 `mod.json` 的 `parent` 改为 `timing`。如果原来的换算器已导入，先移除旧副本。导入新文件夹，启用「工具」「时间工具」「采样点换算」。
4. 在「时间工具」打开换算器。输入 25 毫秒，48 kHz 下应显示 1200 个采样点。停用「时间工具」后换算器消失，重新启用后它会回来。

分享给使用默认工作区的人时，可保留 `parent` 为 `editing`。若收到的文件夹指定了不存在的分类，接收方可以点「导入到综合编辑」。这个选择只影响接收方的本机副本。取消会中止导入。希望保留原分类时，先在接收方完成第 1、2 步。

## 工作区如何组织 Mod

[注册表](../workspace/registry.py)按 `id` 和 `parent` 组织清单。[工作区页面](../workspace/web/workspace.js)根据启用状态生成导航。顶栏项 `toolbar` 和页签 `tab` 位于顶层。页签下可以放分组 `group` 或分类 `category`，分类里放工具 `tool`。预装工具的 `page` 由代码提供，导入工具的 `entry` 则指向包内网页。

~~~text
工具 (tools)
├── 综合编辑 (editing)
├── 引擎 (engine)
│   └── 随机容器播放器 (random-container)
└── Nuendo (nuendo)
    ├── 对齐 (nuendo-alignment)
    ├── 批处理 (nuendo-batch)
    └── 编辑 (nuendo-edit)
~~~

可对照[工具页签](../workspace/mods/tools/mod.json)、[引擎分类](../workspace-mods/engine/mod.json)、[随机容器播放器](../workspace-mods/random-container/mod.json)。看到「等待父项挂载」时，沿树向上启用缺少的父项。

## 接入本机功能

以「检查这台电脑能否找到 FFmpeg」为例。工作区的 Python 服务可以读取自己的 PATH 并生成结果页。这个例子不执行 FFmpeg，也不要求安装它。

**1. 新建 `EngineWeb/local_tools/mods/ffmpeg-check/mod.json`。**

~~~json
{"id":"ffmpeg-check","kind":"tool","name":"检查 FFmpeg","parent":"editing","page":"ffmpeg-check"}
~~~

**2. 新建 `EngineWeb/local_tools/__init__.py`。**

~~~python
from pathlib import Path
from shutil import which

mod_dirs = (Path(__file__).parent / "mods",)

def page(name):
    if name != "ffmpeg-check":
        return None
    status = "已找到 FFmpeg" if which("ffmpeg") else "PATH 中未找到 FFmpeg"
    return "text/html", f'<!doctype html><meta charset="utf-8"><h1>{status}</h1>'
~~~

**3. 在 [EngineWeb/open_workspace.py](../open_workspace.py) 中，紧接 `providers = []` 加上两行，保持相同缩进。**

~~~python
    import local_tools
    providers.append(local_tools)
~~~

重启工作区，启用「工具 → 综合编辑 → 检查 FFmpeg」。打开后会显示当前工作区进程能否找到 FFmpeg。`mod_dirs` 告诉工作区到哪里读取清单，`page(name)` 根据清单的 `page` 提供页面。对其他模块的请求返回 `None`。

需要用 Harken Host 播放声音时，按[给工作区加一个播放按钮](HARKEN.md)注册引擎工具。其他本机服务可沿着[启动入口](../open_workspace.py)、[页面和请求分发](../workspace/server.py)、[引擎工具的 post 与 mounted](../workbench/workspace_mods.py)查看随机容器的实现。普通导入的 Web Mod 无法获得这些接口。仅运行自己信任的工作区源码。
