# 用 Harken Host 试听

[返回工作区首页](../README.md) · [已准备好程序，直接接入](#连接引擎并播放测试音)

工作区会启动本机 Harken Host，无需打开 Nuendo。播放随附的测试音只需要 Host 和 Python 音频依赖。随机容器和 XY 演奏还需要下表中的两个素材工具。

| 程序 | 源码与构建位置 | 在工作区中的用途 |
| --- | --- | --- |
| `harken_host.exe` | Harken 的 [Host](https://github.com/xindong/harken-studio/tree/HarkenStudio-0.9.4/HarkenEngine/Tool/Host) | 运行引擎，通过 `remote-serve` 接收播放命令 |
| `packc.exe` | Harken 的 [PackC](https://github.com/xindong/harken-studio/blob/HarkenStudio-0.9.4/HarkenStudio/Source/Tooling/PackC/CMakeLists.txt) | 把试听素材打包为 `.pack` |
| `make_world.exe` | VenusWorkspace 的 [make_world.cpp](fixtures/make_world.cpp) 和 [构建脚本](harken/build_preview_author.ps1) | 使用 HarkenCore 生成试听所需的 `.vnworld` |

本页记录了在 Windows x64 上验证过的 Harken 0.9.4 组合。换用其他版本时，需要同时确认 Remote v3 通信和 `.pack`、`.vnworld` 的格式兼容性。可先[播放随附测试音](#连接引擎并播放测试音)，再[导入自己的素材](#试听自己的素材)验证两个配套工具。开发新工具见[引擎工具示例](mod-sdk/HARKEN.md)。

## 从源码构建

[下载 Harken 0.9.4 源码 ZIP](https://github.com/xindong/harken-studio/archive/refs/tags/HarkenStudio-0.9.4.zip) · [查看 Host 源码](https://github.com/xindong/harken-studio/tree/HarkenStudio-0.9.4/HarkenEngine/Tool/Host)

下列步骤使用同一个 [0.9.4 标签](https://github.com/xindong/harken-studio/tree/HarkenStudio-0.9.4)。准备 Python、CMake 3.25+、Ninja，以及 Visual Studio 2022 的 MSVC x64、C++ Clang 工具和 Windows SDK。使用 git clone 时还需安装 Git。详见[上游构建环境](https://github.com/xindong/harken-studio/blob/HarkenStudio-0.9.4/README.zh-CN.md)。

在 VenusWorkspace 根目录打开 PowerShell。下面的命令会在旁边创建 `harken-studio` 目录。如果使用上面的 ZIP，把解压后含 `CMakePresets.json` 的目录改名为 `harken-studio`，放到与 VenusWorkspace 平级的位置，跳过第一行 `git clone`。

~~~powershell
git clone --depth 1 --branch HarkenStudio-0.9.4 https://github.com/xindong/harken-studio.git ..\harken-studio
Push-Location ..\harken-studio
cmake --preset windows-release -B build-nc -DHARKEN_BUILD_CORE=ON -DHARKEN_BUILD_TOOLS=ON
cmake --build build-nc --config RelWithDebInfo --target harken_host harken_packc --parallel 8
Pop-Location
(Resolve-Path ..\harken-studio\build-nc\bin\RelWithDebInfo\harken_host.exe).Path
~~~

最后一行输出的路径可以直接填到「Harken 引擎」。同一目录里还有 `packc.exe`。只想播放测试音可以直接跳到[连接引擎](#连接引擎并播放测试音)。

继续构建 `make_world.exe` 时，0.9.4 的[属性表](https://github.com/xindong/harken-studio/blob/HarkenStudio-0.9.4/HarkenEngine/Source/Runtime/core/include/harken/core/generated/harken_playable_property_runtime.g.h)用枚举表示循环次数和 3D 开关。下面的命令只在本次编译中补上[预览工具](fixtures/make_world.cpp)使用的对应宏。请在同一个 PowerShell 窗口中运行。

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

## 连接引擎并播放测试音

1. 首次使用音频工具时，双击 `EngineWeb\Install Audio Dependencies.cmd` 安装 Python 依赖。如果工具页已经打开，安装完成后点「重新连接」。
2. 在「设置 → Mod 管理」依次启用「工具」「引擎」「Harken 引擎」，点「完成」。回到「工具」，搜索并打开「Harken 引擎」。
3. 在「下次启动的 Host」填入 `harken_host.exe` 的完整路径，点「保存路径」，再点「接入引擎」。工作区会启动 Host。「当前会话」显示「本窗口已接入」和进程 PID 后，点「播放测试音」，应能从 Windows 音频输出听到一声短音。
4. 如果要换版本，先保存新路径。等所有已接入的窗口都点过「释放引擎」后，再接入并核对「运行文件」。

如果显示「本窗口已接入」却不能播放，先核对「当前会话」中的运行文件和引擎版本。目标文件是上面生成的 `harken_host.exe`，本教程使用 0.9.4。已保存的路径要在下次启动时才生效。Host 还需要支持 Remote v3，并能读取随附的测试素材。编辑 `.hsp` 工程使用的 [HarkenStudioCLI.exe](../HarkenStudioWeb/README.md) 不能代替 Host。

## 试听自己的素材

请将 `packc.exe` 放在 `harken_host.exe` 旁边。`make_world.exe` 可以放在同一目录，也可以保留在构建位置 `EngineWeb\harken\bin`。在「设置 → Mod 管理 → 工具 → 引擎」下启用想用的 Mod。

- 打开「随机容器播放器」，点「本地文件…」，选择几段 WAV、FLAC 或 OGG，点「播放容器」。例如，导入三段不同的脚步声，连续触发几次听听组合效果。
- 打开「XY 演奏器」，点「机械示例」，按住演奏面板。左右移动改变速度，上下移动改变低通截止频率，松手后声音淡出。点「导入音频…」可以换成自己的素材。
