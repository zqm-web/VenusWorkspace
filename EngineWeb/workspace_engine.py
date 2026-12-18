"""Start the independent Workspace's engine bridge or issue a single-use view ticket."""
import json
from pathlib import Path
import re
import secrets
import sys
import time
from http import HTTPStatus
from urllib.parse import parse_qs, urlsplit

from workbench.workspace_mods import TOOLS
from workbench.local_extension import extension

PLAYBACK_TOOLS = {"harken-engine", "random-container", "xy-performance"}
AUDITION_TOOLS = {"harken-engine"}
if extension is not None:
    PLAYBACK_TOOLS.update(extension.playback_tools)
    AUDITION_TOOLS.update(extension.audition_tools)

ROOT = Path(__file__).resolve().parent


def issue_ticket(window_id, tool):
    from importlib.util import find_spec

    packages = ["numpy", "soundfile", "scipy"]
    if tool == "sound-design":
        packages.append("jsonschema")
    missing = [name for name in packages if find_spec(name) is None]
    if missing:
        message = ("缺少 " + "、".join(missing) +
                   "。请运行 EngineWeb 目录里的 Install Audio Dependencies.cmd，然后点「重新连接」。")
        print(json.dumps({"error": message}))
        return

    from launch import current_bridge
    from websockets.sync.client import connect

    from websockets.exceptions import ConnectionClosed, InvalidStatus

    deadline = time.monotonic() + 12
    while True:
        port, token = current_bridge(max(.1, deadline - time.monotonic()), entrypoint=Path(__file__))
        origin = f"http://127.0.0.1:{port}"
        try:
            with connect(f"ws://127.0.0.1:{port}/control", origin=origin, proxy=None,
                         open_timeout=2, close_timeout=1) as client:
                client.send(json.dumps({"token": token}))
                if "state" not in json.loads(client.recv(timeout=3)):
                    raise RuntimeError("工作台尚未就绪。")
                client.send(json.dumps({"action": "clipPanelTicket", "windowId": window_id, "tool": tool}))
                ticket = json.loads(client.recv(timeout=3))["result"]
                print(json.dumps({"port": port, "ticket": ticket}))
                return
        except (OSError, ConnectionClosed, InvalidStatus):
            # An idle instance may exit between discovery and the socket upgrade.
            if time.monotonic() >= deadline:
                raise
            time.sleep(.1)


def run():
    from workbench.bridge import Bridge, main
    from workbench.features import page_assets
    from workbench.version import backend_version

    pages = set(TOOLS.values()) - {"/"}
    assets = page_assets()
    default_client = "/workspace-engine/client.js"
    clients = {default_client: ROOT / "workbench/web/workspace-engine-client.js"}
    if extension is not None:
        clients.update(extension.client_assets)
    class WorkspaceBridge(Bridge):
        idle_seconds = 6

        def __init__(self):
            super().__init__()
            self.windows = {}
            self.local_commands = extension.Commands(self) if extension is not None else None

        def ticket_scope(self, command):
            window_id, tool = command.get("windowId", ""), command.get("tool", "")
            if not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", window_id) or tool not in TOOLS:
                raise ValueError("Invalid Workspace tool ticket")
            return window_id, tool

        def join_owner(self, scope):
            if scope is None:
                return object()
            window_id, tool = scope
            owner, clients = self.windows.setdefault(window_id, (object(), {}))
            clients[tool] = clients.get(tool, 0) + 1
            return owner

        def dispatch(self, owner, command, connection_state):
            if command.get("action") == "auditionTicket":
                scope = connection_state.get("scope")
                if not scope or scope[1] not in AUDITION_TOOLS:
                    raise ValueError("请从引擎页开始试听。")
                ticket = secrets.token_urlsafe(32)
                with self.lock:
                    self.panel_tickets[ticket] = time.monotonic() + 4, scope
                return dict(result=ticket, state=self.engine.status(owner))
            if self.local_commands is not None:
                handled = self.local_commands.dispatch(owner, command, connection_state)
                if handled is not None:
                    return handled
            if command.get("action") == "release":
                for worker in self.features.random.controller.cancel_workers(owner):
                    worker.join()
            return super().dispatch(owner, command, connection_state)

        def leave_owner(self, owner, scope):
            if scope is None:
                return super().leave_owner(owner, scope)
            window_id, tool = scope
            with self.lock:
                clients = self.windows[window_id][1]
                clients[tool] -= 1
                if clients[tool]:
                    return
                del clients[tool]
                if not clients:
                    del self.windows[window_id]
                    if self.local_commands is not None:
                        self.local_commands.close_window(window_id)
                if tool == "sound-design" and not any(
                        tool in open_tools for _, open_tools in self.windows.values()):
                    self.features.kit.close()
                if tool == "xy-performance":
                    self.features.xy.release(owner)
                workers = (self.features.random.controller.cancel_workers(owner)
                           if tool == "random-container" else ())
                if tool in PLAYBACK_TOOLS and PLAYBACK_TOOLS.isdisjoint(clients):
                    self.engine.release(owner)
            # A worker may be finishing a clip compilation. Other windows stay responsive.
            for worker in workers:
                worker.join()

        def request(self, connection, request):
            from settings import ADDRESS
            if request.headers.get("Host") != ADDRESS:
                return connection.respond(HTTPStatus.FORBIDDEN, "Local connections only")
            url = urlsplit(request.path)
            if url.path == "/control" and request.headers.get("Origin") == f"http://{ADDRESS}":
                # Reserve the idle grace period for the WebSocket authentication handshake.
                with self.lock:
                    if self.retiring:
                        return connection.respond(HTTPStatus.SERVICE_UNAVAILABLE, "Engine is closing")
                    self.last_activity = time.monotonic()
            if url.path in clients:
                reply = connection.respond(HTTPStatus.OK, clients[url.path].read_text(encoding="utf-8"))
                del reply.headers["Content-Type"]
                reply.headers["Content-Type"] = "text/javascript; charset=utf-8"
                reply.headers["Cache-Control"] = "no-store"
                return reply
            if url.path not in assets and url.path not in ("/control", "/ready", "/identity"):
                return connection.respond(HTTPStatus.NOT_FOUND, "Not found")
            reply = super().request(connection, request)
            if url.path not in pages or reply.status_code != HTTPStatus.OK:
                return reply
            parent_port = parse_qs(url.query).get("workspace", [""])[0]
            if not re.fullmatch(r"[0-9]{1,5}", parent_port) or not 0 < int(parent_port) <= 65535:
                return connection.respond(HTTPStatus.FORBIDDEN, "Open this tool in Workspace")
            client = extension.page_clients.get(url.path, default_client) if extension is not None else default_client
            body = reply.body.replace(b"/panel/js/browser-workspace.js", client.encode("ascii"))
            reply.body = body
            del reply.headers["Content-Length"]
            reply.headers["Content-Length"] = str(len(body))
            if "X-Frame-Options" in reply.headers:
                del reply.headers["X-Frame-Options"]
            del reply.headers["Content-Security-Policy"]
            reply.headers["Content-Security-Policy"] = (
                f"default-src 'self'; connect-src 'self' ws://{ADDRESS}; "
                f"frame-ancestors http://127.0.0.1:{parent_port} file:; base-uri 'none'")
            return reply

    return main(backend_version(), bridge_class=WorkspaceBridge)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--ticket":
        issue_ticket(*sys.argv[2:])
    else:
        raise SystemExit(run())
