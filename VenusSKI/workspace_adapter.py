"""Expose selected panel content to the independent browser without a host connection."""
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
import sqlite3
from contextlib import closing
import workspace_tools
from workspace_panels import PAGES, PanelPages

HERE = Path(__file__).resolve().parent
PANEL = HERE / "Source/panel"

class PanelFragments(HTMLParser):
    """Keep the original markup for specific elements, including nested sections."""
    def __init__(self, source, ids):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.ids = ids
        self.parts = {}
        self.lines = [0]
        for line in source.splitlines(keepends=True):
            self.lines.append(self.lines[-1] + len(line))
        self.tag = None
        self.depth = 0
        self.feed(source)

    def source_position(self):
        line, col = self.getpos()
        return self.lines[line - 1] + col

    def handle_starttag(self, tag, attrs):
        if self.tag:
            if tag == self.tag:
                self.depth += 1
            return
        attrs = dict(attrs)
        key = attrs.get("id") or attrs.get("data-tool")
        if key in self.ids and key not in self.parts:
            self.tag, self.key, self.start, self.depth = tag, key, self.source_position(), 1

    def handle_endtag(self, tag):
        if self.tag != tag:
            return
        self.depth -= 1
        if not self.depth:
            end = self.source.index(">", self.source_position()) + 1
            self.parts[self.key] = self.source[self.start:end]
            self.tag = None

@lru_cache(maxsize=None)
def fragment(key):
    parts = PanelFragments((PANEL / "legacy-panel.html").read_text(encoding="utf-8"), {key}).parts
    return parts[key]

class PanelIntegration:
    mod_dirs = (HERE / "workspace-mods",)
    host_frame_pages = frozenset((*PAGES, *workspace_tools.FILES, "node-align"))
    host_frame_kind = "panel"
    frame_sources = {"sheet-naming": ("https://*.feishu.cn",)}
    settings_scripts = ("js/core.js", "js/caps.js", "js/host-transport.js", "js/project.js", "js/agent.js", "js/ui.js")
    tool_scripts = ("js/core.js", "tools/node-align-model.js", "tools/node-align.js")

    def __init__(self):
        self.panels = PanelPages(fragment, PANEL)

    def migrate_installed(self, database):
        with closing(sqlite3.connect(database)) as db, db:
            for key in ("nuendo", "nuendo-alignment"):
                db.execute("INSERT OR IGNORE INTO installed SELECT ? FROM installed WHERE id = 'alignment'", (key,))
            db.execute("DELETE FROM installed WHERE id = 'alignment'")

    def scripts(self, files):
        return "".join(f'<script defer src="/panel/{file}"></script>' for file in files)

    def settings(self, shell):
        pages = (("api", "API 设置"), ("sys", "系统"))
        buttons = "".join(f'<button class="sp-tab" data-settings="{key}">{name}</button>' for key, name in pages)
        content = "".join(f'<section class="legacy-settings" id="settings-{key}" hidden>{fragment("tab-"+key)}</section>'
                          for key, _ in pages)
        shell = (shell.replace('href="/panel-shell.css"', 'href="/panel/style.css"')
                .replace("<!-- settings buttons -->", buttons)
                .replace("<!-- settings content -->", content)
                .replace("<!-- settings scripts -->", self.scripts(self.settings_scripts) +
                         '<script defer src="/panel/workspace-settings.js"></script>'))
        return self.panels.settings(shell)

    def page(self, name):
        if name != "node-align":
            return self.panels.page(name) or workspace_tools.page(name)
        return "text/html", (
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Event 节点对齐</title>'
            '<script src="/workspace-host-bridge.js"></script>'
            '<link rel="stylesheet" href="/panel/style.css">'
            + self.scripts(self.tool_scripts) + '<script defer src="/panel/workspace-tab.js"></script>'
            '</head><body><main id="tabp-tools" class="tabp on">'
            '<div class="tw-main"><div class="tw-stage">'
            + fragment("node-align-card").replace('class="tool-view"', 'class="tool-view on"', 1)
            + '</div></div></main></body></html>'
        )

    def asset(self, route, registry):
        resource = self.panels.asset(route, registry) or workspace_tools.asset(route, registry)
        if resource is not None:
            return resource
        if route == "/panel/workspace-settings.js":
            return "text/javascript", (HERE / "workspace-settings.js").read_text(encoding="utf-8")
        file = route.removeprefix("/panel/")
        if not route.startswith("/panel/"):
            return None
        if file in self.tool_scripts and file not in self.settings_scripts:
            if not any(node["mounted"] and node.get("page") == "node-align" for node in registry.state()):
                return None
        if file in (*self.settings_scripts, *self.tool_scripts, "style.css"):
            return ("text/css" if file.endswith(".css") else "text/javascript",
                    (PANEL / file).read_text(encoding="utf-8"))
        return None
