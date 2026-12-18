import json
import msvcrt
import os
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

from settings import BASE_PORT, PORT, ROOT, SERVICE_DIR, identity, session_file
from workbench.version import backend_version

sys.path.insert(0, str(ROOT / "vendor/websockets-15.0.1-py3-none-any.whl"))
from websockets.sync.client import connect
from websockets.exceptions import ConnectionClosed


def live_session(port):
    try:
        record = json.loads(session_file(port).read_text(encoding="utf-8"))
        url = f"http://127.0.0.1:{port}/identity"
        with build_opener(ProxyHandler({})).open(url, timeout=0.4) as reply:
            if reply.read(80).decode() == identity(record["token"]):
                return record
    except (OSError, ValueError, KeyError):
        pass
    return None


def live_token():
    record = live_session(PORT)
    return record["token"] if record else None


def retire(port, record):
    address = f"127.0.0.1:{port}"
    with connect("ws://" + address + "/control", origin="http://" + address, proxy=None,
                 open_timeout=1, close_timeout=0.3) as client:
        client.send(json.dumps({"token": record["token"]}))
        client.recv(timeout=1)
        client.send(json.dumps({"action": "updateWorkbench", "version": record["version"]}))
        try:
            client.recv(timeout=1)
        except ConnectionClosed:
            pass


def current_bridge(timeout=8, entrypoint=None):
    version = backend_version()
    SERVICE_DIR.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout
    with (SERVICE_DIR / "launch.lock").open("a+b") as lock:
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise TimeoutError("工作台正在更新。")
                time.sleep(0.08)

        # Only step aside to BASE_PORT + 1 while an ancient unversioned bridge
        # is actively listening on BASE_PORT; return to BASE_PORT once it exits.
        legacy = live_session(BASE_PORT)
        port = BASE_PORT + 1 if (legacy and "version" not in legacy) else BASE_PORT
        record = live_session(port) if port != BASE_PORT else legacy
        process = None
        while True:
            if record and record.get("version") != version and not record.get("restarting"):
                version = backend_version()
            if record and record.get("version") == version and not record.get("restarting"):
                return port, record["token"]
            if record:
                if not record.get("restarting"):
                    try:
                        retire(port, record)
                    except (OSError, ConnectionClosed):
                        pass
            elif process is None:
                with (SERVICE_DIR / "startup.log").open("ab") as log:
                    process = subprocess.Popen(
                        [Path(sys.executable).with_name("pythonw.exe"), "-B", "-X",
                         f"pycache_prefix={SERVICE_DIR / 'bytecode' / version}", entrypoint or ROOT / "bridge.py"],
                        cwd=ROOT, env={**os.environ, "HARKEN_WORKBENCH_PORT": str(port)},
                        stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                        creationflags=subprocess.CREATE_NO_WINDOW)
            elif process.poll() is not None:
                raise RuntimeError(f"工作台启动失败，请查看 {SERVICE_DIR / 'startup.log'}")
            if time.monotonic() >= deadline:
                raise TimeoutError("工作台正在更新。")
            time.sleep(0.08)
            record = live_session(port)


def ensure_bridge():
    return current_bridge()[1]


if __name__ == "__main__":
    port, token = current_bridge()
    os.startfile(f"http://127.0.0.1:{port}/panel/#{token}")
