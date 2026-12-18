import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
BIN = ROOT / "harken/bin"
WORLD_AUTHOR = Path(os.environ.get("HARKEN_WORLD_AUTHOR") or BIN / "make_world.exe")
STATE = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local") / "VenusSound/EngineWeb"


def default_host():
    configured = os.environ.get("HARKEN_HOST")
    if configured:
        return configured
    name = "harken_host.exe"
    paths = [BIN / name]
    versions = Path(os.environ.get("ProgramFiles") or r"C:\Program Files") / "HarkenSound/HarkenStudio/Versions"
    paths.extend(sorted(versions.glob("*/" + name), key=lambda p: p.stat().st_mtime_ns, reverse=True))
    found = shutil.which(name)
    if found:
        paths.append(Path(found))
    return next((str(path) for path in paths if path.is_file()), "")


def authoring_tools(host):
    if not host:
        raise ValueError("请在「Harken 引擎」中保存本机 harken_host.exe 的完整路径。")
    packc = Path(host).with_name("packc.exe")
    if not packc.is_file():
        raise FileNotFoundError(f"找不到所选引擎配套的 packc.exe，请放到 Host 同一目录：{packc}")
    configured = os.environ.get("HARKEN_WORLD_AUTHOR")
    if configured:
        author = Path(configured)
    else:
        beside_host = packc.with_name("make_world.exe")
        author = beside_host if beside_host.is_file() else WORLD_AUTHOR
    if not author.is_file():
        raise FileNotFoundError("找不到 make_world.exe。请将配套文件放到 Host 同一目录，"
                                "或用 EngineWeb/harken/build_preview_author.ps1 编译。")
    return packc, author


DEFAULT_HOST = default_host()
BASE_PORT = int(os.environ.get("HARKEN_WORKBENCH_BASE_PORT", "48765"))
PORT = int(os.environ.get("HARKEN_WORKBENCH_PORT", BASE_PORT))
ADDRESS = f"127.0.0.1:{PORT}"
URL = "http://" + ADDRESS
SERVICE_DIR = Path(os.environ.get("HARKEN_WORKBENCH_SERVICE_DIR", STATE))

def session_file(port):
    return SERVICE_DIR / ("session.json" if port == BASE_PORT else f"session-{port}.json")


SESSION = session_file(PORT)
CONFIG = STATE / "settings.json"


def save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, suffix=".tmp") as file:
        tmp = Path(file.name)
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def identity(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()
