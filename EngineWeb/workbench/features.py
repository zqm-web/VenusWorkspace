"""Page URLs and command handlers for the features mounted by the workbench."""
from dataclasses import dataclass
from html import escape
from pathlib import Path

from features.engine_console import api as console
from features.random_container.api import RandomContainerAPI
from features.sound_design.api import KIT, Kit
from features.xy_performance.api import XYPerformanceAPI
from settings import ROOT
from .local_extension import extension


@dataclass(frozen=True)
class Page:
    frame: str
    title: str
    embedded: str
    root: Path
    urls: dict


FEATURES = ROOT / "features"
PAGES = (
    Page("harken-engine", "Harken 引擎", "/ski/engine.html",
         FEATURES / "engine_console/web", {
             "/": "index.html", "/ski/engine.html": "index.html",
             "/app.js": "app.js", "/style.css": "style.css"}),
    Page("random-container", "随机容器播放器", "/randomcontainer/embedded.html",
         FEATURES / "random_container/web", {
             "/randomcontainer/": "index.html", "/randomcontainer/embedded.html": "index.html",
             "/randomcontainer/app.js": "app.js", "/randomcontainer/style.css": "style.css"}),
    Page("xy-performance", "XY 演奏器", "/xy/embedded.html", FEATURES / "xy_performance/web", {
        "/xy/": "index.html", "/xy/embedded.html": "index.html",
        "/xy/app.js": "app.js", "/xy/style.css": "style.css"}),
    Page("sound-design", "声音设计草图", "/sounddesign/embedded.html", KIT / "web", {
        "/sounddesign/": "index.html", "/sounddesign/embedded.html": "index.html",
        "/sounddesign/sketch.js": "sketch.js", "/sounddesign/sketch.css": "sketch.css"}),
)

if extension is not None:
    PAGES += extension.pages(Page)

EMBEDDED_PAGES = {page.embedded for page in PAGES}
STANDALONE_PAGES = {url for page in PAGES for url in page.urls if url.endswith("/")}
MIME = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json"}


def page_assets():
    files = {url: page.root / filename for page in PAGES for url, filename in page.urls.items()}
    if extension is not None:
        files.update(extension.extra_assets)
    return {url: (path, MIME[path.suffix]) for url, path in files.items()}


def workspace_frames():
    return "\n".join(
        f'<iframe id="{escape(page.frame)}" title="{escape(page.title)}" '
        f'data-src="{escape(page.embedded)}" hidden></iframe>' for page in PAGES
    )


class FeatureCommands:
    def __init__(self, engine):
        self.engine = engine
        self.random = RandomContainerAPI(engine)
        self.kit = Kit()
        self.xy = XYPerformanceAPI(engine)

    def call(self, owner, command, connection_state):
        action = command.get("action")
        if action == "soundDesign":
            result = self.kit.call(command.get("op"), command.get("args"))
        elif action == "xyPerformance":
            result = self.xy.call(owner, command.get("op"), command.get("args") or {})
        elif action == "release":
            self.release(owner)
            return dict(state=self.engine.status(owner), audition=None)
        elif action == "randomContainer":
            result = self.random.call(owner, command.get("op"), command.get("args") or {})
        else:
            return console.call(self.engine, owner, command, connection_state.get("closed"))
        return dict(result=result, state=self.engine.status(owner))

    def release(self, owner):
        try:
            self.xy.release(owner)
        finally:
            self.engine.release(owner)
