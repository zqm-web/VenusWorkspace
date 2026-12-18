"""Discover the local Mod catalog and resolve installed nodes against their parents."""
import json
from pathlib import Path
import re
import sqlite3
from contextlib import closing
from threading import Lock

PARENT_KINDS = {"toolbar": (), "tab": (), "group": ("tab",), "category": ("tab", "group"), "tool": ("category",)}

class Registry:
    def __init__(self, directories, database):
        self.nodes = {}
        self.origins = {}
        for directory in directories:
            for manifest in sorted(directory.glob("*/mod.json")):
                node = json.loads(manifest.read_text(encoding="utf-8"))
                key = node["id"]
                if not re.fullmatch(r"[a-z][a-z0-9-]*", key) or key in self.nodes:
                    raise ValueError(f"Invalid or duplicate Mod ID in {manifest}")
                if not node.get("name") or node["kind"] not in PARENT_KINDS:
                    raise ValueError(f"Invalid Mod descriptor: {manifest}")
                if bool(node.get("parent")) != bool(PARENT_KINDS[node["kind"]]):
                    raise ValueError(f"Invalid parent for {key}")
                self.nodes[key] = node
                self.origins[key] = directory
        for node in self.nodes.values():
            parent = self.nodes.get(node.get("parent"))
            if parent and parent["kind"] not in PARENT_KINDS[node["kind"]]:
                raise ValueError(f"Wrong parent kind for {node['id']}")
        self.database = Path(database)
        self.lock = Lock()
        self.removals = {}
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS installed (id TEXT PRIMARY KEY)")

    def state(self):
        with self.lock, closing(sqlite3.connect(self.database)) as db:
            installed = {row[0] for row in db.execute("SELECT id FROM installed")}
            removals = self.removals.copy()
        def mount_version(node):
            version = 0
            while node:
                version += removals.get(node["id"], 0)
                node = self.nodes.get(node.get("parent"))
            return version
        def mounted(key):
            if key is None:
                return True
            node = self.nodes.get(key)
            return bool(node and key in installed and mounted(node.get("parent")))
        return [dict(node, installed=key in installed, mounted=mounted(key), mountVersion=mount_version(node))
                for key, node in self.nodes.items()]

    def set_installed(self, key, enabled):
        if key not in self.nodes:
            raise ValueError("无效的 Mod 或安装状态")
        self._set_installed((key,), enabled)

    def set_all_installed(self, enabled):
        self._set_installed(self.nodes, enabled)

    def _set_installed(self, keys, enabled):
        if type(enabled) is not bool:
            raise ValueError("无效的安装状态")
        sql = "INSERT OR IGNORE INTO installed VALUES (?)" if enabled else "DELETE FROM installed WHERE id = ?"
        with self.lock, closing(sqlite3.connect(self.database)) as db:
            with db:
                db.executemany(sql, ((key,) for key in keys))
            if not enabled:
                for key in keys:
                    self.removals[key] = self.removals.get(key, 0) + 1
