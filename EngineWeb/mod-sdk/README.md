# Workspace Mod Host API v1

此接口让**从文件夹导入的 Web Mod**请求有限的 Nuendo 能力。Mod 仍在隔离页面中运行，做功能不需要改 Workspace 或 SKI 源码。首版仅支持选中的**循环标记**，不支持位置标记、新建/删除、批量事务或任意宿主命令。

## 直接试用

先在 V 中[选好工作区](../../README.md#nuendo-的-v-入口)，再到「设置 → Mod 管理 → 导入 Mod」选择 [marker-preview](examples/marker-preview) 或 [marker-rename](examples/marker-rename) 文件夹。两份示例都包含客户端脚本。启用「工具」「综合编辑」和对应示例，在 Nuendo 测试工程里选中循环标记，再打开工具试用。

普通网页工具可以从[采样点换算](examples/sample-counter)开始。[打包规则和源码扩展](EXTENDING.md)

## 做一个 Mod

复制标记示例并修改 ID 和页面即可。自己创建时，文件夹内放置 `mod.json`、`index.html`、自己的 JavaScript 和 [workspace-host-client.js](workspace-host-client.js)。

~~~json
{"id":"my-marker-preview","name":"循环标记预览","entry":"index.html","hostApi":{"version":1,"capabilities":["markers.read"]}}
~~~

用普通脚本标签先加载 workspace-host-client.js，再加载自己的脚本。导入、启用后，在 Nuendo 的 V 面板中打开。在独立浏览器里可以显示页面，但工程操作返回 OPEN_IN_NUENDO。

在按钮回调里调用：

~~~js
const { markers } = await VenusModHost.readSelectedMarkers();
// markers: [{ ref: "临时引用", description: "当前名字" }]
~~~

Workspace 会显示自己的授权提示，Mod 不能替用户确认。只读 Mod 只声明 markers.read。要提供改名，在同一份清单里同时声明 markers.read 和 markers.rename，再调用：

~~~js
await VenusModHost.renameMarker(markers[0].ref, "木地板_01");
~~~

renameMarker 只处理一个标记。Workspace 会显示旧名和新名，再请求独立确认。一次读取产生的引用仅适用于原窗口、原工程状态，最多 120 秒；写入尝试后应重新读取。修改名称以外没有任何写权限。状态变了就重新读取；WRITE_UNKNOWN 表示不能确定是否写入，先去工程核对，**不要自动重试**。目前不承诺 Nuendo 中的单步撤销，不能依赖它。建议先用测试工程。

常见错误：DENIED（用户取消）、NOT_DECLARED（没在清单里申请）、MOD_INACTIVE（已停用、隐藏、移除或替换）、READ_AGAIN（先重新读取）、PROJECT_CHANGED（目标或工程已变）、HOST_UNAVAILABLE（宿主不支持或暂不可用）、OPEN_IN_NUENDO、WRITE_UNKNOWN。每次操作需用户明确确认。
