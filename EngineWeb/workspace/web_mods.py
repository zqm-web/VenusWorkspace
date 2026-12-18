"""Import local static Web tool snapshots with no trusted Workspace provider."""
import base64
import binascii
from contextlib import closing
import json
import os
import re
import sqlite3
from pathlib import Path, PurePosixPath
from uuid import uuid4

MAX_BYTES = 4 * 1024 * 1024
MAX_FILES = 128
MAX_REQUEST = ((MAX_BYTES + 2) // 3) * 4 + 65536
ID = re.compile(r"[a-z][a-z0-9-]{0,63}")
PART = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
ROUTE = re.compile(r"/web-mods/([a-z][a-z0-9-]{0,63})/(.+)")
TYPES = {
    ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
    ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
}
MANIFEST_FIELDS = {"id", "name", "kind", "parent", "entry", "description", "order", "hostApi"}
HOST_CAPABILITIES = {"markers.read", "markers.rename"}


class MissingCategory(ValueError):
    def __init__(self, parent):
        self.parent = parent
        super().__init__(f"当前工作区没有分类「{parent}」。")


def valid_path(name):
    return (isinstance(name, str) and len(name) <= 240
            and all(PART.fullmatch(part) for part in name.split("/")))


def read_bundle(data):
    raw = data.get("files")
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_FILES:
        raise ValueError("请选择包含 mod.json 的文件夹，每个 Mod 最多 128 个文件。")
    files, used, total = {}, set(), 0
    for file in raw:
        if not isinstance(file, dict):
            raise ValueError("文件列表格式不正确。")
        name, encoded = file.get("path"), file.get("base64")
        if not valid_path(name) or name.casefold() in used:
            raise ValueError("文件名无效或重复，请使用不含空格的英文字母、数字、点、下划线或连字符。")
        if not isinstance(encoded, str) or (name != "mod.json" and PurePosixPath(name).suffix.lower() not in TYPES):
            raise ValueError("首版只支持 HTML、CSS、JavaScript 和常用位图。")
        try:
            decoded = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError("无法读取选中的文件。") from None
        total += len(decoded)
        if total > MAX_BYTES:
            raise ValueError("每个 Web Mod 最多 4 MiB。")
        used.add(name.casefold())
        files[name] = (encoded, decoded)
    try:
        manifest = json.loads(files["mod.json"][1].decode("utf-8-sig"))
    except (KeyError, UnicodeError, ValueError, RecursionError):
        raise ValueError("文件夹根目录需要有效的 mod.json。") from None
    if not isinstance(manifest, dict) or manifest.keys() - MANIFEST_FIELDS:
        raise ValueError("mod.json 含不支持的字段。Web Mod 不可声明宿主权限。")
    key, name, entry = (manifest.get(field) for field in ("id", "name", "entry"))
    if not isinstance(key, str) or not ID.fullmatch(key):
        raise ValueError("Mod ID 无效，请用小写英文字母开头，可包含数字和连字符。")
    if not isinstance(name, str) or not name.strip() or len(name) > 80:
        raise ValueError("请填写不超过 80 个字符的 Mod 名称。")
    if manifest.get("kind", "tool") != "tool":
        raise ValueError("首版只支持工具类型的 Web Mod。")
    if not valid_path(entry) or entry not in files or PurePosixPath(entry).suffix.lower() != ".html":
        raise ValueError("entry 必须指向此文件夹里的 HTML 文件。")
    parent = manifest.get("parent", "editing")
    if not isinstance(parent, str) or not ID.fullmatch(parent):
        raise ValueError("parent 必须是已有工具分类的 ID。")
    description, order = manifest.get("description", ""), manifest.get("order", 100)
    if not isinstance(description, str) or len(description) > 240 or type(order) is not int:
        raise ValueError("Mod 描述或排序无效。")
    node = dict(id=key, name=name.strip(), kind="tool", parent=parent, page=entry,
                description=description, order=max(0, min(order, 10000)))
    if "hostApi" in manifest:
        api = manifest["hostApi"]
        if (not isinstance(api, dict) or set(api) != {"version", "capabilities"}
            or type(api["version"]) is not int or api["version"] != 1
            or not isinstance(api["capabilities"], list) or not 1 <= len(api["capabilities"]) <= 2
            or any(not isinstance(cap, str) or cap not in HOST_CAPABILITIES for cap in api["capabilities"])
            or len(set(api["capabilities"])) != len(api["capabilities"])
            or "markers.read" not in api["capabilities"]):
            raise ValueError("hostApi v1 只支持 markers.read，可同时申请 markers.rename。")
        node["hostApi"] = api
    return node, {name: record[0] for name, record in files.items() if name != "mod.json"}


class WebMods:
    def __init__(self, database, checkout):
        self.database = database
        self.scope = os.path.normcase(str(Path(checkout).resolve()))
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS web_mods (
                scope TEXT NOT NULL, id TEXT NOT NULL, manifest TEXT NOT NULL,
                assets TEXT NOT NULL, enabled INTEGER NOT NULL, revision TEXT NOT NULL,
                PRIMARY KEY (scope, id))""")

    def add(self, data, base_nodes):
        node, files = read_bundle(data)
        if node["id"] in base_nodes:
            raise ValueError("不能覆盖内置或本机预装的 Mod ID。")
        if node["parent"] not in base_nodes and base_nodes.get("editing", {}).get("kind") == "category":
            if data.get("useDefaultCategory") is not True:
                raise MissingCategory(node["parent"])
            node["parent"] = "editing"
        if base_nodes.get(node["parent"], {}).get("kind") != "category":
            raise ValueError("parent 必须指向工作区中已有的工具分类。")
        with closing(sqlite3.connect(self.database)) as db, db:
            try:
                db.execute("INSERT INTO web_mods VALUES (?, ?, ?, ?, 0, ?)",
                           (self.scope, node["id"], json.dumps(node), json.dumps(files), uuid4().hex))
            except sqlite3.IntegrityError:
                raise ValueError("这个 Mod ID 已导入；请先从列表移除旧版本。") from None

    def set_enabled(self, key, enabled):
        if type(enabled) is not bool:
            raise ValueError("无效的启用状态。")
        with closing(sqlite3.connect(self.database)) as db, db:
            changed = db.execute("UPDATE web_mods SET enabled = ?, revision = ? WHERE scope = ? AND id = ?",
                                 (enabled, uuid4().hex, self.scope, key)).rowcount
            if not changed:
                raise ValueError("此 Web Mod 已不在列表里。")

    def remove(self, key, base_nodes):
        if key in base_nodes:
            raise ValueError("内置或本机预装的 Mod 只能停用。")
        with closing(sqlite3.connect(self.database)) as db, db:
            if not db.execute("DELETE FROM web_mods WHERE scope = ? AND id = ?", (self.scope, key)).rowcount:
                raise ValueError("此 Web Mod 已不在列表里。")

    def state(self, base_state):
        base = {node["id"]: node for node in base_state}
        with closing(sqlite3.connect(self.database)) as db:
            rows = db.execute("SELECT manifest, enabled, revision FROM web_mods WHERE scope = ? ORDER BY id",
                              (self.scope,)).fetchall()
        result = []
        for manifest, enabled, revision in rows:
            node = json.loads(manifest)
            if node["id"] in base:
                continue
            parent = base.get(node["parent"], {})
            result.append(dict(node, imported=True, installed=bool(enabled),
                               mounted=bool(enabled and parent.get("kind") == "category" and parent.get("mounted")),
                               mountVersion=revision + ":" + str(parent.get("mountVersion", 0))))
        return result

    def asset(self, route, base_state):
        match = ROUTE.fullmatch(route)
        if not match or not valid_path(match[2]):
            return None
        key, name = match.groups()
        base = {node["id"]: node for node in base_state}
        if key in base:
            return None
        with closing(sqlite3.connect(self.database)) as db:
            record = db.execute("SELECT manifest, assets FROM web_mods WHERE scope = ? AND id = ? AND enabled = 1",
                                (self.scope, key)).fetchone()
        if record is None:
            return None
        parent = base.get(json.loads(record[0])["parent"], {})
        if parent.get("kind") != "category" or not parent.get("mounted"):
            return None
        encoded = json.loads(record[1]).get(name)
        if encoded is None:
            return None
        mime = TYPES[PurePosixPath(name).suffix.lower()]
        return mime, base64.b64decode(encoded)
