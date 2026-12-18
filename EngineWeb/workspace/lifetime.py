"""Keep a loopback service alive while its browser documents or requests are active."""
from contextlib import contextmanager
from pathlib import Path
from threading import Event, Lock
from time import monotonic

PRESENCE = "/workspace-presence"
SCRIPT = "/workspace-presence.js"
SCRIPT_FILE = Path(__file__).with_name("web") / "presence.js"
GRACE = 5


class BrowserLifetime:
    def __init__(self, startup_timeout=90):
        self.lock = Lock()
        self.stopping = Event()
        self.active = 0
        self.revision = 0
        self.deadline = monotonic() + startup_timeout

    @contextmanager
    def hold(self):
        with self.lock:
            self.active += 1
        try:
            yield
        finally:
            with self.lock:
                self.active -= 1
                self.deadline = monotonic() + GRACE

    def visit(self):
        with self.lock:
            self.deadline = monotonic() + GRACE

    def changed(self):
        with self.lock:
            self.revision += 1

    def stream(self, handler):
        if handler.headers.get("Sec-Fetch-Site") != "same-origin":
            return handler.send_error(403)
        with self.hold():
            try:
                handler.send_response(200)
                handler.send_header("Content-Type", "text/event-stream")
                handler.send_header("Cache-Control", "no-store")
                handler.end_headers()
                sent = None
                while not self.stopping.is_set():
                    with self.lock:
                        revision = self.revision
                    if sent != revision:
                        handler.wfile.write(f"event: revision\ndata: {revision}\n\n".encode())
                        sent = revision
                    else:
                        handler.wfile.write(b": connected\n\n")
                    self.stopping.wait(1)
            except OSError:
                pass

    def serve(self, server, can_exit=None):
        server.timeout = 0.25
        try:
            while True:
                server.handle_request()
                with self.lock:
                    if self.active or monotonic() < self.deadline:
                        continue
                    if can_exit is None or can_exit():
                        return
                    self.deadline = monotonic() + GRACE
        finally:
            self.stopping.set()
