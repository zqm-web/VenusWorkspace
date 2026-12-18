"""Open the shared Harken workbench service for a trusted Nuendo tool request."""
import json
import struct
import sys

from launch import current_bridge, live_session
from settings import BASE_PORT, ROOT
from workbench.version import backend_version, workbench_version

sys.path.insert(0, str(ROOT / "vendor/websockets-15.0.1-py3-none-any.whl"))
from websockets.sync.client import connect


def check_panel():
    bv = backend_version()
    wv = workbench_version()
    legacy = live_session(BASE_PORT)
    port = BASE_PORT + 1 if (legacy and "version" not in legacy) else BASE_PORT
    record = live_session(port) if port != BASE_PORT else legacy
    running = bool(record and record.get("version") == bv and not record.get("restarting"))
    return {"success": True, "port": port, "version": wv, "backendReady": running}


def open_panel():
    try:
        port, token = current_bridge(timeout=2.5)
    except TimeoutError:
        return {"success": False, "starting": True}
    address = f"127.0.0.1:{port}"
    with connect("ws://" + address + "/control", origin="http://" + address, proxy=None,
                 open_timeout=1, close_timeout=1) as client:
        client.send(json.dumps({"token": token}))
        if "state" not in json.loads(client.recv(timeout=2)):
            raise ValueError("Missing welcome")
        client.send(json.dumps({"action": "clipPanelTicket"}))
        return {
            "success": True,
            "port": port,
            "ticket": json.loads(client.recv(timeout=2))["result"],
            "version": workbench_version(),
        }


def main():
    inp, out = sys.stdin.buffer, sys.stdout.buffer
    while header := inp.read(4):
        if len(header) != 4:
            return
        size, = struct.unpack("<I", header)
        if not 0 < size <= 8192:
            return
        data = inp.read(size)
        if len(data) != size:
            return
        try:
            action = json.loads(data).get("action")
            if action == "hello":
                result = {"success": True, "protocol": "venus-local-tool", "version": 1}
            elif action == "invalidate":
                result = {"success": True}
            elif action == "check":
                result = check_panel()
            elif action == "openWorkspace":
                from workspace.host import open_workspace
                result = open_workspace()
            elif action == "open":
                result = open_panel()
            else:
                result = {"success": False, "error": "unknownAction"}
        except Exception:
            result = {"success": False, "error": "prolayerUnavailable"}
        response = json.dumps(result).encode("utf-8")
        out.write(struct.pack("<I", len(response)) + response)
        out.flush()


if __name__ == "__main__":
    main()
