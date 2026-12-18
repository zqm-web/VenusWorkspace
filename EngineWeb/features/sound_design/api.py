"""Reach SoundDesignKit projects for the drawing page through the kit's own JSON-lines tool server.

The kit runs as a separate process, the way an agent runs it. Its modules keep
their own names and the page reads and writes the folder the agent uses.
"""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from threading import RLock
from contextlib import suppress

from settings import ROOT

KIT = ROOT.parent / "SoundDesignKit"
# The page describes and draws. Selection, rendering and placement stay with the agent.
PAGE_OPERATIONS = {"project.list", "project.read", "project.history", "design.submit"}


class KitError(RuntimeError):
    pass


class Kit:
    def __init__(self):
        self.lock = RLock()
        self.process = None

    def _start(self):
        if not (KIT / "sketch.py").is_file():
            raise KitError(f"[kit_unavailable] 找不到 {KIT / 'sketch.py'}。请将 SoundDesignKit 与 EngineWeb 放在同一目录下。")
        missing = [name for name in ("soundfile", "jsonschema") if importlib.util.find_spec(name) is None]
        python = Path(sys.executable).with_name("python.exe")
        python = python if python.is_file() else Path(sys.executable)
        if missing:
            interpreter = str(python).replace("'", "''")
            requirements = str(KIT / "requirements-sketch.txt").replace("'", "''")
            raise KitError(f"[kit_unavailable] 声音设计草图缺少 {', '.join(missing)}。请双击 EngineWeb/Install Audio Dependencies.cmd 后重新打开工作台，"
                           f"或在 PowerShell 运行："
                           f" & '{interpreter}' -m pip install -r '{requirements}'")
        self.process = subprocess.Popen(
            [str(python), "-X", "utf8", str(KIT / "sketch.py")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def call(self, operation, args):
        if operation not in PAGE_OPERATIONS:
            raise KitError("[unknown_operation] This operation is not available from the drawing page")
        with self.lock:
            # A reply that never arrived leaves the stream out of step, so a failed process is replaced.
            for attempt in (0, 1):
                if self.process is None or self.process.poll() is not None:
                    self._start()
                try:
                    self.process.stdin.write(json.dumps({"op":operation, "args":args or {}}, ensure_ascii=False) + "\n")
                    self.process.stdin.flush()
                    line = self.process.stdout.readline()
                    if line:
                        break
                except OSError:
                    line = ""
                self.close()
                if attempt:
                    raise KitError("[kit_unavailable] 声音设计工具没有响应，请检查 SoundDesignKit 的 Python 依赖")
        reply = json.loads(line)
        if not reply.get("ok"):
            error = reply.get("error", {})
            raise KitError(f"[{error.get('code', 'error')}] {error.get('message', '')}")
        return reply["result"]

    def close(self):
        with self.lock:
            child, self.process = self.process, None
            if child is None:
                return
            with suppress(OSError):
                child.stdin.close()
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            finally:
                child.stdout.close()
