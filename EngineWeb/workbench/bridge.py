import json
import logging
import secrets
import socket
import sys
import threading
import time
from http import HTTPStatus

from harken.engine import Engine
from .features import EMBEDDED_PAGES, STANDALONE_PAGES, FeatureCommands, page_assets, workspace_frames
from .picker import picker_scope
from native import own_process_tree
from settings import ADDRESS, PORT, ROOT, SESSION, STATE, URL, identity, save_json

sys.path.insert(0, str(ROOT / "vendor/websockets-15.0.1-py3-none-any.whl"))
from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve


PANEL = ROOT.parent / "VenusSKI/Source/panel"
WORKSPACE = ROOT / "workbench/web"
PANEL_ASSETS = page_assets()
PANEL_ASSETS.update({
    "/ski/workspace.html": (WORKSPACE / "ski-workspace.html", "text/html"),
    "/ski/workspace.js": (WORKSPACE / "ski-workspace.js", "text/javascript"),
    "/ski/workspace.css": (WORKSPACE / "ski-workspace.css", "text/css"),
    "/panel/": (PANEL / "legacy-panel.html", "text/html"),
    "/panel/style.css": (PANEL / "style.css", "text/css"),
})
for directory, pattern, mime in (("js", "*.js", "text/javascript"),
                                  ("tools", "*.js", "text/javascript"), ("tools", "*.css", "text/css")):
    for asset in (PANEL / directory).glob(pattern):
        PANEL_ASSETS[f"/panel/{directory}/{asset.name}"] = (asset, mime)


class Bridge:
    idle_seconds = 60

    def __init__(self):
        self.engine = Engine()
        self.features = FeatureCommands(self.engine)
        self.token = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.clients = set()
        self.busy = set()
        self.retiring = False
        self.wake = threading.Event()
        self.panel_tickets = {}
        self.last_activity = time.monotonic()

    def request(self, connection, request):
        if request.headers.get("Host") != ADDRESS:
            return connection.respond(HTTPStatus.FORBIDDEN, "Local connections only")
        route = request.path.split("?", 1)[0]
        if route == "/control":
            if request.headers.get("Origin") != URL:
                return connection.respond(HTTPStatus.FORBIDDEN, "Invalid origin")
            return None
        if route == "/identity":
            return connection.respond(HTTPStatus.OK, identity(self.token))
        if route == "/ready":
            return connection.respond(HTTPStatus.SERVICE_UNAVAILABLE if self.retiring else HTTPStatus.OK, "")
        if route in PANEL_ASSETS:
            path, mime = PANEL_ASSETS[route]
            data = path.read_text(encoding="utf-8")
            if route == "/ski/workspace.html":
                data = data.replace("<!-- feature pages -->", workspace_frames())
        elif route == "/.local/plans/feishu-marker-naming/panel-settings.js":
            # The standalone browser uses public defaults only.
            data, mime = "", "text/javascript"
        else:
            return connection.respond(HTTPStatus.NOT_FOUND, "Not found")
        response = connection.respond(HTTPStatus.OK, data)
        del response.headers["Content-Type"]
        response.headers["Content-Type"] = mime + "; charset=utf-8"
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        embedded = route in STANDALONE_PAGES
        framing = "'self'" if embedded else "'none'"
        if route == "/ski/workspace.html":
            framing = "file:"
        elif route in EMBEDDED_PAGES:
            framing = "'self' file:"
        else:
            response.headers["X-Frame-Options"] = "SAMEORIGIN" if embedded else "DENY"
        panel_policy = ("; script-src-attr 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
                        if route == "/panel/" else "")
        response.headers["Content-Security-Policy"] = (
            f"default-src 'self'; connect-src 'self' ws://{ADDRESS}; frame-ancestors {framing}; base-uri 'none'"
            + panel_policy)
        return response

    def ticket_scope(self, command):
        return None

    def join_owner(self, scope):
        return object()

    def leave_owner(self, owner, scope):
        self.features.release(owner)

    def dispatch(self, owner, command, connection_state):
        return self.features.call(owner, command, connection_state)

    def control(self, ws):
        scope = None
        connection_state = {}
        try:
            auth = json.loads(ws.recv(timeout=4))
            launcher = secrets.compare_digest(auth.get("token", "").encode(), self.token.encode())
            with self.lock:
                deadline, scope = self.panel_tickets.pop(auth.get("panelTicket"), (0, None))
                from_panel = deadline > time.monotonic()
            if not (launcher or from_panel):
                ws.close(1008, "Open via launcher")
                return
        except (TimeoutError, ValueError, TypeError, AttributeError, ConnectionClosed):
            ws.close(1008)
            return
        with self.lock:
            admitted = not self.retiring
            if admitted:
                self.clients.add(ws)
                owner = self.join_owner(scope)
        if not admitted:
            ws.close(1012, "Updating workbench")
            return
        if scope is not None:
            from websockets.protocol import State
            connection_state["scope"] = scope
            connection_state["closed"] = lambda: ws.state is not State.OPEN
        try:
            ws.send(json.dumps(dict(state=self.engine.status(owner))))
            for msg in ws:
                with self.lock:
                    admitted = not self.retiring
                    if admitted:
                        self.busy.add(ws)
                if not admitted:
                    ws.close(1012, "Updating workbench")
                    break
                try:
                    command = json.loads(msg)
                    if (command.get("action") == "updateWorkbench" and launcher
                            and command.get("version") == self.version):
                        with self.lock:
                            if not self.retiring:
                                save_json(SESSION, dict(token=self.token, version=self.version, restarting=True))
                                self.retiring = True
                                self.wake.set()
                        return
                    if command.get("action") == "clipPanelTicket" and launcher:
                        now = time.monotonic()
                        with self.lock:
                            self.panel_tickets = {key:row for key,row in self.panel_tickets.items() if row[0] > now}
                            ticket = secrets.token_urlsafe(32)
                            self.panel_tickets[ticket] = (now + 30, self.ticket_scope(command))
                        response = dict(result=ticket, state=self.engine.status(owner))
                    else:
                        with picker_scope(connection_state.get("closed")):
                            response = self.dispatch(owner, command, connection_state)
                except Exception as exc:
                    logging.warning("Command failed: %s", exc)
                    response = dict(error=str(exc), state=self.engine.status(owner))
                ws.send(json.dumps(response))
                with self.lock:
                    self.busy.discard(ws)
                    if self.retiring:
                        self.wake.set()
        except ConnectionClosed:
            pass
        finally:
            try:
                self.leave_owner(owner, scope)
            finally:
                with self.lock:
                    self.clients.discard(ws)
                    self.busy.discard(ws)
                    self.last_activity = time.monotonic()
                    if self.retiring:
                        self.wake.set()

    def idle_shutdown(self, server):
        while True:
            self.wake.wait(2)
            self.wake.clear()
            with self.lock:
                now = time.monotonic()
                idle = (now - self.last_activity > self.idle_seconds and
                        not any(deadline > now for deadline, _ in self.panel_tickets.values()))
                shutdown = not self.clients and (self.retiring or idle)
                if shutdown:
                    self.retiring = True
                peers = self.clients - self.busy if self.retiring else ()
            if shutdown:
                server.shutdown()
                return
            for peer in peers:
                peer.close(1012, "Updating workbench")


def main(version=None, bridge_class=Bridge):
    if version is None:
        from .version import backend_version
        version = backend_version()
    STATE.mkdir(parents=True, exist_ok=True)
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        sock.bind(("127.0.0.1", PORT))
    except OSError:
        sock.close()
        return 2
    sock.listen()
    logging.basicConfig(filename=STATE / "bridge.log", level=logging.WARNING, encoding="utf-8")
    own_process_tree()
    bridge = bridge_class()
    bridge.version = version
    try:
        previous = json.loads(SESSION.read_text(encoding="utf-8"))
        if previous.get("restarting"):
            bridge.token = previous["token"]
    except (OSError, ValueError, KeyError):
        pass
    with serve(bridge.control, sock=sock, origins=[URL], process_request=bridge.request,
               compression=None, max_size=1024*1024, close_timeout=2, server_header=None) as server:
        save_json(SESSION, dict(token=bridge.token, version=version))
        threading.Thread(target=bridge.idle_shutdown, args=(server,), daemon=True).start()
        server.serve_forever()
    # Do not remove the discovery file here: a replacement may already own
    # the port. The launcher verifies liveness before reusing a session.
    return 0


if __name__ == "__main__":
    sys.exit(main())
