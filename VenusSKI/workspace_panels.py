"""Mount the original Venus panel pages and title-bar controls in Workspace."""
import json
from pathlib import Path
import sys


def ple_directory():
    if sys.platform != "win32":
        return ""
    import ctypes
    documents = ctypes.create_unicode_buffer(260)
    # CSIDL_PERSONAL follows the current user's redirected Documents folder.
    if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, documents) != 0 or not documents.value:
        return ""
    return str(Path(documents.value) / "Steinberg/Nuendo/User Presets/Project Logical Editor") + chr(92)



PAGES = {
    "agent": ("Agent", "tabp-agent",
              ("core", "caps", "commands", "host-transport", "project", "agent")),
    "venus": ("Venus 能力", "tabp-cap", ("core", "caps", "commands", "ui")),
    "nuendo-commands": ("Nuendo 指令", "tabp-cap", ("core", "caps", "commands", "ui")),
    "ple": ("PLE", "tabp-ple", ("core", "ple_schema", "ple_composer", "ple")),
}


class PanelPages:
    def __init__(self, fragment, panel_dir):
        self.fragment = fragment
        self.panel_dir = panel_dir
        self.here = Path(__file__).resolve().parent

    def settings(self, shell):
        extensions = "".join(
            f'<template id="template-{sidebar}">{self.fragment(sidebar)}</template>'
            for sidebar in ("log-sidebar", "proj-sidebar")
        )
        extensions += ('<script defer src="/panel/js/log.js"></script>'
                       '<script defer src="/panel/workspace-toolbar.js"></script>')
        return shell.replace("<!-- panel extensions -->", extensions)

    def page(self, name):
        if name not in PAGES:
            return None
        title, section, scripts = PAGES[name]
        source = self.fragment(section).replace('class="tabp"', 'class="tabp on"', 1)
        if name == "nuendo-commands":
            # Commands become executable after the host supplies its list and a command is selected.
            source = (source
                      .replace('onclick="runQE()"', 'aria-disabled="true" style="opacity:.5" title="请在 Nuendo 面板中选择并执行指令"')
                      .replace('id="qe-cap">Transport Info', 'id="qe-cap">尚未选择 Nuendo 指令')
                      .replace('选择能力后点击执行...', '浏览器预览未连接 Nuendo，无法执行宿主指令。'))
        tags = "".join(f'<script defer src="/panel/js/{script}.js"></script>' for script in scripts)
        return "text/html", (
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
            '<script src="/workspace-host-bridge.js"></script>'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            f'<title>{title}</title><link rel="stylesheet" href="/panel/style.css">{tags}'
            '<script defer src="/panel/workspace-tab.js"></script></head>'
            f'<body data-workspace-page="{name}"><main id="main">{source}</main></body></html>'
        )

    def asset(self, route, registry):
        if route in ("/panel/workspace-toolbar.js", "/panel/workspace-tab.js"):
            return "text/javascript", (self.here / route.rsplit("/", 1)[1]).read_text(encoding="utf-8")
        if route == "/panel/js/log.js":
            return "text/javascript", (self.panel_dir / "js/log.js").read_text(encoding="utf-8")
        if not route.startswith("/panel/js/"):
            return None
        active = {node.get("page") for node in registry.state() if node["mounted"]}
        for name in active.intersection(PAGES):
            for script in PAGES[name][2]:
                if route == f"/panel/js/{script}.js":
                    source = (self.panel_dir / f"js/{script}.js").read_text(encoding="utf-8")
                    if script == "ple_schema":
                        source = source.replace('const PLE_PRESET_DIR = "";',
                                                "const PLE_PRESET_DIR = " + json.dumps(ple_directory(), ensure_ascii=False) + ";")
                    return "text/javascript", source
        return None
