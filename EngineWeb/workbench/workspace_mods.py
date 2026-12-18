"""Mount the standalone Harken tools in a Workspace without loading audio libraries at startup."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
from urllib.request import ProxyHandler, build_opener

from .local_extension import extension

ROOT = Path(__file__).resolve().parents[1]
mod_dirs = (ROOT / "workspace-mods",)
TOOLS = {
    "harken-engine": "/ski/engine.html",
    "random-container": "/randomcontainer/embedded.html",
    "xy-performance": "/xy/embedded.html",
    "sound-design": "/sounddesign/embedded.html",
    "studio-web": "/",
}
if extension is not None:
    TOOLS.update(extension.tools)
host_frame_pages = frozenset(TOOLS)
host_frame_kind = "engine"
STUDIO_LOCK = threading.Lock()
STUDIO_CHILD = None


def page(name):
    if name not in TOOLS:
        return None
    return "text/html", (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<link rel="stylesheet" href="/engine-tools/{name}/mount.css">'
        f'<script defer src="/engine-tools/{name}/mount.js"></script></head>'
        f'<body data-tool="{name}"><div role="status">正在连接…</div>'
        '<button type="button" hidden>重新连接</button></body></html>'
    )


def mounted(registry, name):
    return name in TOOLS and any(node["mounted"] and node.get("page") == name for node in registry.state())


def asset(route, registry):
    match = re.fullmatch(r"/engine-tools/([a-z-]+)/(mount\.css|mount\.js)", route)
    if not match or not mounted(registry, match[1]):
        return None
    mime = "text/css" if match[2].endswith(".css") else "text/javascript"
    return mime, (ROOT / "workbench/web" / match[2]).read_text(encoding="utf-8")


def _studio_ready(address):
    try:
        with build_opener(ProxyHandler({})).open(address + "/identity", timeout=.4) as response:
            return json.load(response) == {"module": "harken-studio-web", "version": 1}
    except (OSError, ValueError):
        return False


def _studio_url():
    global STUDIO_CHILD
    port = int(os.environ.get("HARKEN_STUDIO_WEB_PORT", "48979"))
    address = f"http://127.0.0.1:{port}"
    with STUDIO_LOCK:
        if _studio_ready(address):
            return address + "/"
        if STUDIO_CHILD is None or STUDIO_CHILD.poll() is not None:
            service = ROOT.parent / "HarkenStudioWeb/server.py"
            if not service.is_file():
                raise RuntimeError("未安装 Harken Studio Web。")
            data_dir = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "VenusSound/Workspace/studio"
            data_dir.mkdir(parents=True, exist_ok=True)
            with (data_dir / "startup.log").open("ab") as log:
                STUDIO_CHILD = subprocess.Popen(
                    [sys.executable, "-B", str(service), "--port", str(port), "--settings", str(data_dir / "project.json"),
                     "--workspace-lifetime"],
                    cwd=service.parent, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline and STUDIO_CHILD.poll() is None:
            if _studio_ready(address):
                return address + "/"
            time.sleep(.1)
    raise RuntimeError("Harken Studio Web 启动失败，请检查工作台的 studio/startup.log。")


def post(route, body, registry, origin):
    match = re.fullmatch(r"/api/engine-tools/([a-z-]+)/(open|check)", route)
    if not match or not mounted(registry, match[1]):
        return None
    name = match[1]
    window_id = body.get("windowId") if isinstance(body, dict) else None
    if not isinstance(window_id, str) or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", window_id):
        return None
    port = re.fullmatch(r"http://127\.0\.0\.1:([0-9]{1,5})", origin or "")
    if not port or not 0 < int(port[1]) <= 65535:
        return None
    try:
        version = None
        if name != "studio-web":
            from .version import workbench_version
            version = workbench_version()
        if match[2] == "check":
            return "application/json", json.dumps({"version": version})
        if name == "studio-web":
            url = _studio_url()
        else:
            # The launcher imports port and session settings at process startup.
            # Use a separate service directory so the DAW's existing bridge is never retired.
            state = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "VenusSound/Workspace/engine"
            audio_python = state.parent / "audio-python/Scripts/python.exe"
            instance = os.environ.get("VENUS_WORKSPACE_ENGINE_INSTANCE")
            if instance:
                state = state / str(int(instance))
            env = {**os.environ, "HARKEN_WORKBENCH_SERVICE_DIR": str(state),
                   "HARKEN_WORKBENCH_BASE_PORT": os.environ.get("HARKEN_WORKSPACE_ENGINE_PORT", "48978")}
            run = subprocess.run(
                [str(audio_python) if audio_python.is_file() else sys.executable,
                 "-B", str(ROOT / "workspace_engine.py"), "--ticket", window_id, name], cwd=ROOT,
                env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=16,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if run.returncode:
                raise RuntimeError("引擎工作台启动失败，请查看工作台的 engine/startup.log。")
            result = json.loads(run.stdout)
            if result.get("error"):
                raise RuntimeError(result["error"])
            url = f"http://127.0.0.1:{int(result['port'])}{TOOLS[name]}?workspace={port[1]}#{result['ticket']}"
        return "application/json", json.dumps({"url": url, "version": version}, ensure_ascii=False)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
        return "application/json", json.dumps({"error": str(exc)}, ensure_ascii=False)
