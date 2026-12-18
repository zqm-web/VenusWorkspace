# 声音设计草图

在 Workspace 打开「声音设计草图」，输入需求和听感，在画布上画声音的能量变化。可为多个声音层分别画曲线、写用途与备注。「保存草稿」保存当前版本，「确认交给 AI」将当前版本标记为已确认。重新进入页面后可以从列表打开已保存的草图。

草图只需 Python、jsonschema 和 soundfile。独立环境可以从源码根目录运行 `python -m pip install -r SoundDesignKit/requirements-sketch.txt`。soundfile 用于打开包含已摆放音频的现有草图时检查素材范围。

网页与下面的命令共用 `%LOCALAPPDATA%\VenusSound\SoundDesign\workspace` 中的 SQLite 数据库。可在启动前设置 `SOUND_DESIGN_WORKSPACE` 改用其他目录。未点保存的内容暂存在当前浏览器，正式版本保存到数据库。

```powershell
'{"op":"project.list","args":{}}' | python SoundDesignKit/sketch.py
```

工具按行接收和返回 UTF-8 JSON。支持列出草图 `project.list`、读取指定或最新版本 `project.read`、查看版本记录 `project.history` 以及保存和确认 `design.submit`。保存时传入当前的 `base_revision`，新建时传入 0。过期的版本号会返回 `revision_conflict`，保留已保存的版本。
