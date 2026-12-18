"""Expose individual Nuendo tool previews using the original panel markup and controllers."""
from html import escape
from pathlib import Path

PANEL = Path(__file__).resolve().parent / "Source/panel"
PROJECT = ("js/host-transport.js", "js/project.js")
NAMING = (
    *PROJECT, "tools/marker-naming-model.js", "tools/feishu-sheet-client.js",
    "tools/marker-description-client.js", "tools/marker-naming-controller.js",
    "tools/marker-naming-service.js",
    "tools/sheet-naming.js", "tools/marker-naming.js", "tools/marker-naming.css",
)
FILES = {
    "sfx-align": (*PROJECT, "js/tools.js", "tools/align.js"),
    "distribute": ("js/tools.js", "tools/distribute.js"),
    "sheet-naming": NAMING,
    "skill-clock": ("tools/skill-clock-picker.js", "tools/skill-clock.js", "tools/skill-clock.css"),
    "harken-arrangement": ("tools/harken-workspace.js",),
}


def page(name):
    if name not in FILES:
        return None
    from workspace_adapter import fragment

    card = name if name in ("sfx-align", "distribute") else name + "-card"
    markup = fragment(card).replace('class="tool-view"', 'class="tool-view on"', 1)
    prefix = "/nuendo-tools/" + name + "/"
    resources = []
    for file in ("style.css", "js/core.js", *FILES[name]):
        url = escape(prefix + file)
        if file.endswith(".css"):
            resources.append(f'<link rel="stylesheet" href="{url}">')
        else:
            resources.append(f'<script defer src="{url}"></script>')
    resources.append('<script defer src="/panel/workspace-tab.js"></script>')
    return "text/html", (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<script src="/workspace-host-bridge.js"></script>'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        + "".join(resources) + '</head><body><main class="tabp on" id="tabp-tools"><div class="tw-main">'
        '<div class="tw-stage">' + markup + '</div></div></main></body></html>'
    )


def asset(route, registry):
    if not route.startswith("/nuendo-tools/"):
        return None
    name, _, file = route.removeprefix("/nuendo-tools/").partition("/")
    if name not in FILES or file not in ("style.css", "js/core.js", *FILES[name]):
        return None
    if not any(node["mounted"] and node.get("page") == name for node in registry.state()):
        return None
    mime = "text/css" if file.endswith(".css") else "text/javascript"
    return mime, (PANEL / file).read_text(encoding="utf-8")
